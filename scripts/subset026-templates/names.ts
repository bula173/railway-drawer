/**
 * @file names.ts
 * @brief Template names of the SUBSET-026 chapter 5 procedures (procedures.mjs keys). The SUBSET-026 section
 *        number leads the name where the procedure's section is known for certain (5.4 Start of Mission,
 *        5.5 End of Mission, 5.6 Shunting initiated by driver, 5.10 Level transitions, 5.15 RBC/RBC handover);
 *        the others carry the procedure's name only.
 */
export const S026_GROUP = 'ETCS – SUBSET-026 rozdz. 5';

export const S026_NAMES: Record<string, { name: string; description?: string }> = {
  '01': { name: '5.4 Start of Mission – L2, valid position' },
  '02': { name: '5.4 Start of Mission – L2, invalid position' },
  '03': { name: '5.4 Start of Mission – L1' },
  '04': { name: '5.4 Start of Mission – L0' },
  '05': { name: '5.5 End of Mission' },
  '06': { name: '5.6 Shunting initiated by driver' },
  '07': { name: 'Shunting ordered by trackside' },
  '08': { name: 'Override (passing the EoA)' },
  '09': { name: 'Stop if in Staff Responsible (P137)' },
  '10': { name: 'Entry into Full Supervision' },
  '11': { name: 'Entry into On Sight' },
  '12': { name: 'Staff Responsible' },
  '13': { name: 'Train Trip and Post Trip' },
  '14': { name: 'Train Trip after passing the EoA – L1' },
  '15': { name: 'Change of cab' },
  '16': { name: 'Reversing' },
  '17': { name: '5.10 Level transition L0 → L1' },
  '18': { name: '5.10 Level transition L1 → L2' },
  '19': { name: '5.10 Level transition L2 → L1' },
  '20': { name: '5.10 Level transition L2 → NTC' },
  '21': { name: '5.15 RBC/RBC handover' },
  '22': { name: 'Conditional emergency stop (M15)' },
  '23': { name: 'Unconditional emergency stop (M16)' },
  '24': { name: 'Joining and splitting' },
  '25': { name: 'Sleeping and Passive shunting' },
  '26': { name: 'Non Leading' },
  '27': { name: 'Isolation' },
  '28': { name: 'Limited Supervision' },
  '29': { name: 'Track ahead free' },
  '30': { name: '5.10 Entry into Unfitted (L1 → L0)' },
};
