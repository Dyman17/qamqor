import React, { useRef, useState } from 'react';
import { View, TextInput, Text } from 'react-native';
import { X } from 'phosphor-react-native/lib/module/icons/X';
import { KeyboardShell, FormScroll } from '../keyboard';
import { useTheme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { Animal } from '../types';
import { useSession } from '../state/session';
import { useTopPad } from '../state/useTopPad';
import { columnStyle } from '../navigation/layout';
import { Banner, Button, Chip, Field, SelectField, TopBar } from '../ui';

const SPECIES = ['CATTLE', 'HORSE', 'CAMEL', 'SHEEP', 'GOAT'] as const satisfies readonly Animal['species'][];

/** which field an error belongs to: its own message under the field, anything else (the network, a limit) a banner over the button */
const errorField = (e: Tx | null): 'name' | 'tag' | 'form' | null => (!e ? null : e.k === 'add.err.name' ? 'name' : e.k === 'add.err.tag' || e.k === 'err.conflict.tag' ? 'tag' : 'form');

export const AddAnimalScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { colors, typography } = useTheme();
  const { t: tr, tx: txt } = useI18n();
  const topPad = useTopPad(0);
  const { canEditBoundaries } = useSession();
  const pens = useLoad(() => api.getGeofences());
  const tagRef = useRef<TextInput>(null);
  const breedRef = useRef<TextInput>(null);
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [breed, setBreed] = useState('');
  const [species, setSpecies] = useState<Animal['species']>('CATTLE');
  const [penId, setPenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Tx | null>(null);
  const submitting = useRef(false); // blocks a double tap before the state re-renders

  const submit = async () => {
    if (submitting.current) return;
    if (!name.trim()) return setError(tx('add.err.name'));
    if (!tag.trim()) return setError(tx('add.err.tag'));
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createAnimal({
        name: name.trim(),
        tag: tag.trim(),
        species,
        ...(breed.trim() ? { breed: breed.trim() } : {}),
        ...(penId && canEditBoundaries ? { penId } : {}),
      });
      navigation.replace('Profile', { animalId: created.id });
    } catch (e) {
      setError(errorTx(e, 'tag'));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const where = errorField(error);
  const penList = pens.data ?? [];

  return (
    <KeyboardShell>
      <View style={{ flex: 1, backgroundColor: colors.surface0, paddingTop: topPad }}>
        <TopBar title={tr('add.title')} onBack={() => navigation.goBack()} backIcon={X} backLabel={tr('common.close')} />
        <FormScroll keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={[{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24, rowGap: 24 }, columnStyle('form')]}>
          <Field
            label={tr('add.name')}
            error={where === 'name' && error ? txt(error) : null}
            value={name}
            maxLength={120}
            onChangeText={(v) => {
              setName(v);
              if (where === 'name') setError(null);
            }}
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => tagRef.current?.focus()}
          />
          <Field
            ref={tagRef}
            label={tr('add.tag')}
            error={where === 'tag' && error ? txt(error) : null}
            value={tag}
            maxLength={60}
            onChangeText={(v) => {
              setTag(v);
              if (where === 'tag') setError(null);
            }}
            autoCapitalize="characters"
            returnKeyType="next"
            blurOnSubmit={false}
            onSubmitEditing={() => breedRef.current?.focus()}
          />
          <View style={{ rowGap: 8 }}>
            <Text accessibilityRole="header" style={[typography.labelL, { color: colors.ink }]}>
              {tr('add.species')}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8, rowGap: 16, paddingVertical: 8 }}>
              {SPECIES.map((s) => (
                <Chip key={s} selected={species === s} label={tr(`species.${s}` as const)} onPress={() => setSpecies(s)} />
              ))}
            </View>
          </View>
          <Field ref={breedRef} label={tr('add.breed')} placeholder={tr('add.optional')} value={breed} maxLength={120} onChangeText={setBreed} returnKeyType="done" />
          {canEditBoundaries && penList.length > 0 ? (
            <SelectField
              label={tr('add.pen')}
              pickTitle={tr('add.pen.pick')}
              cancelLabel={tr('common.cancel')}
              value={penId ?? ''}
              options={[{ key: '', label: tr('pen.none') }, ...penList.map((p) => ({ key: p.id, label: p.name }))]}
              onChange={(k) => setPenId(k || null)}
            />
          ) : null}
          {canEditBoundaries && pens.error ? <Banner kind="danger" text={pens.error} actionLabel={tr('common.retry')} onAction={pens.reload} /> : null}
          {where === 'form' && error ? <Banner kind="danger" text={txt(error)} /> : null}
        </FormScroll>
        <View style={{ paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>
          <Button testID="add-save" block label={tr('add.save')} loading={busy} onPress={submit} />
        </View>
      </View>
    </KeyboardShell>
  );
};
