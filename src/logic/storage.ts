import { C_TEAM_KEYS, DEFAULT_STATE, STORAGE_KEY } from '../constants/defaults.js';
import { applyApril2026PhotoPreset } from '../constants/april2026Preset.js';
import { applyJune2026PhotoPreset } from '../constants/june2026Preset.js';
import { applyMay2026PhotoPreset } from '../constants/may2026Preset.js';
import type { CCRCalendarState, CTeamKey, DayOverride } from '../types/ccr.js';
import { downloadTextFile, toDateKey } from '../utils/date.js';
import { validateBackupState } from './backupValidation.js';

const BEFORE_RESTORE_KEY = `${STORAGE_KEY}_before_restore`;

function cTeamDepartmentsFromMembers(members: string[]) {
  return {
    conveyor: members[0] ? [members[0]] : [],
    robot: members[1] ? [members[1]] : [],
    main: members[2] ? [members[2]] : [],
  };
}

function cloneDefaultState(): CCRCalendarState {
  const state = JSON.parse(JSON.stringify(DEFAULT_STATE)) as CCRCalendarState;
  return applyJune2026PhotoPreset(applyMay2026PhotoPreset(applyApril2026PhotoPreset(state)));
}

/** Reset means restore this date's shipped defaults immediately, just as reload does. */
export function resetDateToDefaults(state: CCRCalendarState, dateKey: string): CCRCalendarState {
  const defaults = cloneDefaultState();
  const next = { ...state };
  for (const key of ['overrides', 'offDays', 'comments', 'saturdayOvertime'] as const) {
    const record = { ...state[key] };
    delete record[dateKey];
    if (Object.prototype.hasOwnProperty.call(defaults[key], dateKey)) {
      Object.assign(record, { [dateKey]: structuredClone(defaults[key][dateKey]) });
    }
    Object.assign(next, { [key]: record });
  }
  return next;
}

function sameNames(left: string[] = [], right: string[] = []) {
  const normalizedLeft = left.filter(Boolean);
  const normalizedRight = right.filter(Boolean);
  return (
    normalizedLeft.length === normalizedRight.length &&
    normalizedLeft.every((name, index) => name === normalizedRight[index])
  );
}

function findMatchingCTeamKey(
  cTeams: CCRCalendarState['cTeams'],
  members: string[],
): CTeamKey | '' {
  return C_TEAM_KEYS.find((teamKey) => sameNames(cTeams[teamKey].members, members)) || '';
}

function normalizeMonthCTeamKeys(
  defaultKeys: CCRCalendarState['monthCTeamKeys'],
  parsedKeys: CCRCalendarState['monthCTeamKeys'] | undefined,
  manualFlags: Record<string, boolean>,
) {
  const merged = {
    ...defaultKeys,
    ...parsedKeys,
  };
  const normalized: CCRCalendarState['monthCTeamKeys'] = {};
  let previousKey: CTeamKey | undefined;

  for (const monthKey of Object.keys(merged).sort()) {
    const cTeamKey = merged[monthKey];
    if (!cTeamKey) continue;

    const isDefaultKey = Object.prototype.hasOwnProperty.call(defaultKeys, monthKey);
    const isManualKey = manualFlags[monthKey] === true;

    if (!isDefaultKey && !isManualKey && previousKey === cTeamKey) {
      continue;
    }

    normalized[monthKey] = cTeamKey;
    previousKey = cTeamKey;
  }

  return normalized;
}

function normalizeMonthCTeams(
  defaultMonthCTeams: CCRCalendarState['monthCTeams'],
  parsedMonthCTeams: CCRCalendarState['monthCTeams'] | undefined,
  cTeams: CCRCalendarState['cTeams'],
  manualFlags: Record<string, boolean>,
) {
  const merged = {
    ...defaultMonthCTeams,
    ...parsedMonthCTeams,
  };
  const normalized: CCRCalendarState['monthCTeams'] = {};

  for (const [monthKey, members] of Object.entries(merged)) {
    const isDefaultMonth = Object.prototype.hasOwnProperty.call(defaultMonthCTeams, monthKey);
    const isManualMonth = manualFlags[monthKey] === true;
    const matchedTeamKey = findMatchingCTeamKey(cTeams, members);

    if (!isDefaultMonth && !isManualMonth && matchedTeamKey) {
      continue;
    }

    normalized[monthKey] = members;
  }

  return normalized;
}

function mergeOverrides(
  defaultOverrides: Record<string, DayOverride>,
  parsedOverrides: Record<string, DayOverride> | undefined,
) {
  const merged: Record<string, DayOverride> = {
    ...defaultOverrides,
    ...parsedOverrides,
  };

  for (const [dateKey, defaultOverride] of Object.entries(defaultOverrides)) {
    const parsedOverride = parsedOverrides?.[dateKey];
    if (!parsedOverride || (!defaultOverride.presetAm && !defaultOverride.presetPm)) continue;

    const nextOverride: DayOverride = {
      ...defaultOverride,
      ...parsedOverride,
    };

    if (defaultOverride.presetAm && parsedOverride.am === defaultOverride.presetAm) {
      delete nextOverride.am;
      nextOverride.presetAm = defaultOverride.presetAm;
    }

    if (defaultOverride.presetPm && parsedOverride.pm === defaultOverride.presetPm) {
      delete nextOverride.pm;
      nextOverride.presetPm = defaultOverride.presetPm;
    }

    merged[dateKey] = nextOverride;
  }

  return merged;
}

export function mergeState(parsed: Partial<CCRCalendarState>): CCRCalendarState {
  const defaults = cloneDefaultState();
  const mergedCTeams = {
    ...defaults.cTeams,
    ...Object.fromEntries(
      C_TEAM_KEYS.map((key) => {
        const parsedTeam = parsed.cTeams?.[key];
        const defaultTeam = defaults.cTeams[key];
        const members = parsedTeam?.members ?? defaultTeam.members;
        const departments = parsedTeam?.departments
          ? {
              ...defaultTeam.departments,
              ...parsedTeam.departments,
            }
          : cTeamDepartmentsFromMembers(members);
        return [
          key,
          {
            ...defaultTeam,
            ...parsedTeam,
            members,
            departments,
          },
        ];
      }),
    ),
  } as CCRCalendarState['cTeams'];
  const mergedManualMonthCTeamFlags = {
    ...defaults.monthCTeamKeyOverrides,
    ...parsed.monthCTeamKeyOverrides,
  };
  const mergedMonthCTeamKeys = normalizeMonthCTeamKeys(
    defaults.monthCTeamKeys,
    parsed.monthCTeamKeys,
    mergedManualMonthCTeamFlags,
  );
  const mergedMonthCTeams = normalizeMonthCTeams(
    defaults.monthCTeams,
    parsed.monthCTeams,
    mergedCTeams,
    mergedManualMonthCTeamFlags,
  );

  return {
    ...defaults,
    ...parsed,
    dayTeams: {
      ...defaults.dayTeams,
      ...parsed.dayTeams,
    },
    cTeams: mergedCTeams,
    monthStartWithNight: {
      ...defaults.monthStartWithNight,
      ...parsed.monthStartWithNight,
    },
    monthCTeamKeys: mergedMonthCTeamKeys,
    monthCTeamKeyOverrides: mergedManualMonthCTeamFlags,
    monthCTeams: mergedMonthCTeams,
    monthStartPointer: {
      ...defaults.monthStartPointer,
      ...parsed.monthStartPointer,
    },
    monthShiftStartPointer: {
      ...defaults.monthShiftStartPointer,
      ...parsed.monthShiftStartPointer,
    },
    monthStartAnchors: {
      ...defaults.monthStartAnchors,
      ...parsed.monthStartAnchors,
    },
    offDays: {
      ...defaults.offDays,
      ...parsed.offDays,
    },
    overrides: mergeOverrides(defaults.overrides, parsed.overrides),
    comments: {
      ...defaults.comments,
      ...parsed.comments,
    },
    monthMemo: {
      ...defaults.monthMemo,
      ...parsed.monthMemo,
    },
    saturdayOvertime: {
      ...defaults.saturdayOvertime,
      ...parsed.saturdayOvertime,
    },
    serverSave: {
      ...defaults.serverSave,
      ...parsed.serverSave,
    },
    materialRule: {
      ...defaults.materialRule,
      ...parsed.materialRule,
      dateWorkers: {
        ...defaults.materialRule.dateWorkers,
        ...parsed.materialRule?.dateWorkers,
      },
      rotationOrder:
        parsed.materialRule?.rotationOrder ?? defaults.materialRule.rotationOrder,
    },
    sealerRotation: {
      ...defaults.sealerRotation,
      ...parsed.sealerRotation,
    },
    twoWeekTeamRotation: {
      ...defaults.twoWeekTeamRotation,
      ...parsed.twoWeekTeamRotation,
    },
    ui: {
      ...defaults.ui,
      ...parsed.ui,
    },
  };
}

export function loadState(): CCRCalendarState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefaultState();

    const parsed = JSON.parse(raw) as Partial<CCRCalendarState>;
    if (parsed.version !== 2) return cloneDefaultState();
    return mergeState(parsed);
  } catch {
    return cloneDefaultState();
  }
}

export function saveState(state: CCRCalendarState) {
  const nextState: CCRCalendarState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
  return nextState;
}

export function clearStoredState() {
  localStorage.removeItem(STORAGE_KEY);
}

export function exportBackup(state: CCRCalendarState) {
  const today = new Date();
  const filename = `CCR캘린더_백업_${toDateKey(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  )}.json`;
  downloadTextFile(filename, JSON.stringify(state, null, 2));
}

export async function parseBackupFile(file: File) {
  return parseBackupText(await file.text());
}

export function parseBackupText(text: string): CCRCalendarState {
  return mergeState(validateBackupState(JSON.parse(text)));
}

export function preserveStateBeforeRestore(state: CCRCalendarState) {
  // Fail before replacing the current state if its recovery copy cannot be kept.
  try {
    localStorage.setItem(BEFORE_RESTORE_KEY, JSON.stringify(state));
  } catch {
    throw new Error('복원 전 백업을 보관하지 못했습니다. 현재 근무표를 JSON으로 내보낸 뒤 저장 공간을 확보해 주세요.');
  }
}

export function exportStateBeforeRestore() {
  const raw = localStorage.getItem(BEFORE_RESTORE_KEY);
  if (!raw) throw new Error('보관된 복원 전 백업이 없습니다.');
  downloadTextFile('CCR캘린더_복원전_백업.json', raw);
}

