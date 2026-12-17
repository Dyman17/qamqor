import { AnimalsService } from '../src/animals/animals.service';

function setup() {
  const update = jest.fn(async () => ({}));
  const animal = { id: 'a1', farmId: 'f', tagNumber: 'T1', isDemo: false, species: 'COW', name: 'A', createdAt: new Date(), birthDate: new Date('2020-01-01') };
  const prisma: any = {
    animal: { findFirst: jest.fn(async () => animal), update },
    $transaction: async (fn: any) => fn({ animal: { update }, device: {} }),
  };
  const svc = new AnimalsService(prisma);
  jest.spyOn(svc, 'getAnimalById').mockResolvedValue({} as any);
  return { svc, update };
}

describe('PATCH animal birthDate', () => {
  it('null clears the date to null (not 1970-01-01)', async () => {
    const { svc, update } = setup();
    await svc.updateAnimal('u', 'f', 'a1', { birthDate: null } as any);
    expect((update.mock.calls[0] as any)[0].data.birthDate).toBeNull();
  });
  it('a date string is stored as a Date; absent leaves it untouched', async () => {
    const { svc, update } = setup();
    await svc.updateAnimal('u', 'f', 'a1', { birthDate: '2021-03-04' } as any);
    expect((update.mock.calls[0] as any)[0].data.birthDate).toEqual(new Date('2021-03-04'));
    await svc.updateAnimal('u', 'f', 'a1', { name: 'B' } as any);
    expect('birthDate' in (update.mock.calls[1] as any)[0].data).toBe(false);
  });
});
