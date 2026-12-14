import { ArrowLeft } from 'phosphor-react-native/lib/module/icons/ArrowLeft';
import React, { useMemo, useRef, useState } from 'react';
import { KeyboardShell, FormScroll, FormInput } from '../keyboard';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useTheme, Theme } from '../theme/scale';
import { useI18n } from '../i18n/provider';
import { api } from '../services/api';
import { errorTx } from '../services/errors';
import { useLoad } from '../state/useLoad';
import { tx } from '../i18n/translate';
import type { Tx } from '../i18n/types';
import { Animal } from '../types';
import { useTopPad } from '../state/useTopPad';
import { columnStyle, mainButtonStyle } from '../navigation/layout';

const SPECIES = ['CATTLE', 'HORSE', 'CAMEL', 'SHEEP', 'GOAT'] as const satisfies readonly Animal['species'][];

export const AddAnimalScreen: React.FC<{ navigation: any }> = ({ navigation }) => {
  const t = useTheme();
  const { t: tr, tx: txt } = useI18n();
  const { colors, spacing, typography, hit, fs } = t;
  const styles = useMemo(() => createStyles(t), [t]);
  const topPad = useTopPad();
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

  const submit = async () => {
    if (!name.trim() || !tag.trim()) return setError(tx('add.err.required'));
    setBusy(true);
    setError(null);
    try {
      const created = await api.createAnimal({
        name: name.trim(),
        tag: tag.trim(),
        species,
        ...(breed.trim() ? { breed: breed.trim() } : {}),
        ...(penId ? { penId } : {}),
      });
      navigation.replace('Profile', { animalId: created.id });
    } catch (e) {
      setError(errorTx(e, 'tag'));
    } finally {
      setBusy(false);
    }
  };

  const Chip = ({ active, label, onPress }: { active: boolean; label: string; onPress: () => void }) => (
    <TouchableOpacity style={[styles.chip, active && styles.chipActive]} onPress={onPress} accessibilityRole="button">
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <KeyboardShell>
    <FormScroll style={[styles.container, { paddingTop: topPad }]}>
      <TouchableOpacity onPress={() => navigation.goBack()} style={{ marginBottom: spacing.md, minHeight: 48, minWidth: 48, justifyContent: 'center' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          <ArrowLeft color={colors.primary} size={fs(18)} weight="regular" />
          <Text style={[typography.body, { color: colors.primary }]}>{tr('common.back')}</Text>
        </View>
      </TouchableOpacity>
      <Text accessibilityRole="header" style={[typography.title1, { marginBottom: spacing.lg }]}>{tr('add.title')}</Text>

      <Text style={styles.label}>{tr('add.name')}</Text>
      <FormInput style={styles.input} value={name} onChangeText={setName} returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => tagRef.current?.focus()} accessibilityLabel={tr('add.name')} />
      <Text style={styles.label}>{tr('add.tag')}</Text>
      <FormInput ref={tagRef} style={styles.input} value={tag} onChangeText={setTag} autoCapitalize="characters" returnKeyType="next" blurOnSubmit={false} onSubmitEditing={() => breedRef.current?.focus()} accessibilityLabel={tr('add.tag')} />
      <Text style={styles.label}>{tr('add.breed')}</Text>
      <FormInput ref={breedRef} style={styles.input} value={breed} onChangeText={setBreed} returnKeyType="done" accessibilityLabel={tr('add.breed.a11y')} />

      <Text style={styles.label}>{tr('add.species')}</Text>
      <View style={styles.chips}>
        {SPECIES.map((s) => (
          <Chip key={s} active={species === s} label={tr(`species.${s}` as const)} onPress={() => setSpecies(s)} />
        ))}
      </View>

      {(pens.data ?? []).length > 0 && (
        <>
          <Text style={styles.label}>{tr('add.pen')}</Text>
          <View style={styles.chips}>
            <Chip active={penId === null} label={tr('pen.none')} onPress={() => setPenId(null)} />
            {(pens.data ?? []).map((p) => (
              <Chip key={p.id} active={penId === p.id} label={p.name} onPress={() => setPenId(p.id)} />
            ))}
          </View>
        </>
      )}

      {error && <Text style={[typography.caption, { color: colors.signal, marginTop: spacing.md }]}>{txt(error)}</Text>}

      <TouchableOpacity style={styles.btn} onPress={submit} disabled={busy} accessibilityRole="button">
        {busy ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.btnText}>{tr('add.save')}</Text>}
      </TouchableOpacity>
      <View style={{ height: spacing.x12 }} />
    </FormScroll>
    </KeyboardShell>
  );
};

const createStyles = ({ colors, spacing, radius, typography, sizes, scale }: Theme) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.surface0, ...columnStyle('form'), paddingHorizontal: spacing.lg },
    label: { ...typography.caption, color: colors.ink2, marginBottom: spacing.xs, marginTop: spacing.md },
    input: {
      backgroundColor: colors.surface2,
      borderRadius: radius.md,
      minHeight: sizes.touch, minWidth: sizes.touch,
      paddingHorizontal: spacing.md,
      color: colors.ink,
      borderWidth: 1,
      borderColor: colors.borderSubtle,
    },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
    chip: { minHeight: sizes.touch, minWidth: sizes.touch, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radius.pill, backgroundColor: colors.surface1 },
    chipActive: { backgroundColor: colors.primary },
    chipText: { ...typography.caption, color: colors.ink2 },
    chipTextActive: { color: colors.onPrimary, fontWeight: '700' },
    btn: {
      ...mainButtonStyle(scale.w),
      backgroundColor: colors.primary,
      minHeight: sizes.btn, minWidth: sizes.touch,
      borderRadius: radius.btn,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: spacing.xl,
    },
    btnText: { ...typography.bodyL, color: colors.onPrimary },
  });
