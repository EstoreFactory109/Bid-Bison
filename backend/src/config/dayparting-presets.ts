/**
 * Day-parting strategies the autopilot may assign to a campaign. The AI (or the fallback)
 * picks ONE key per campaign; the grid itself is always computed deterministically from the
 * campaign's own hourly data. A preset only constrains which direction that grid may move.
 */
export interface DaypartingPreset {
  key: DaypartingPresetKey;
  label: string;
  description: string;
  allowDown: boolean;
  allowUp: boolean;
}

export type DaypartingPresetKey = 'none' | 'trim_off_hours' | 'boost_peaks' | 'balanced';

export const DAYPARTING_PRESETS: Record<DaypartingPresetKey, DaypartingPreset> = {
  none: {
    key: 'none', label: 'No day-parting',
    description: 'Leave bids flat across the day. For campaigns without a clear hourly pattern.',
    allowDown: false, allowUp: false,
  },
  trim_off_hours: {
    key: 'trim_off_hours', label: 'Trim weak hours',
    description: 'Only lower bids in hours that convert worse than the campaign average. For campaigns above target ACoS.',
    allowDown: true, allowUp: false,
  },
  boost_peaks: {
    key: 'boost_peaks', label: 'Boost strong hours',
    description: 'Only raise bids in hours that convert better than average. For efficient campaigns with room to scale.',
    allowDown: false, allowUp: true,
  },
  balanced: {
    key: 'balanced', label: 'Balanced',
    description: 'Lower weak hours and raise strong ones. For campaigns near target ACoS with a clear pattern.',
    allowDown: true, allowUp: true,
  },
};

export const DAYPARTING_PRESET_KEYS = Object.keys(DAYPARTING_PRESETS) as DaypartingPresetKey[];

export function isDaypartingPresetKey(v: unknown): v is DaypartingPresetKey {
  return typeof v === 'string' && (DAYPARTING_PRESET_KEYS as string[]).includes(v);
}
