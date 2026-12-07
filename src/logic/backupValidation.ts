import type { CCRCalendarState } from '../types/ccr.js';

type JsonObject = Record<string, unknown>;
function requireValue(condition: unknown, path: string): asserts condition {
  if (!condition) throw new Error(`백업 검증 실패: ${path} 항목이 없거나 형식이 올바르지 않습니다.`);
}
function object(value: unknown, path: string): asserts value is JsonObject {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), path);
}
const isString = (value: unknown) => typeof value === 'string';
const isBoolean = (value: unknown) => typeof value === 'boolean';
const isNumber = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const isPointer = (value: unknown) => isNumber(value) && Number.isInteger(value) && Number(value) >= 0;
const isNames = (value: unknown) => Array.isArray(value) && value.every(isString);
const isTeam = (value: unknown) => typeof value === 'string' && ['A', 'B', 'C', 'D', 'E'].includes(value);
const isMonthKey = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const isDateKey = (value: string) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
function fields(value: JsonObject, path: string, checks: Record<string, (value: unknown) => boolean>) {
  for (const [key, check] of Object.entries(checks)) {
    if (key in value) requireValue(check(value[key]), `${path}.${key}`);
  }
}
function records(value: unknown, path: string, keyCheck: (key: string) => boolean, check: (entry: unknown, path: string) => void) {
  object(value, path);
  for (const [key, entry] of Object.entries(value)) {
    requireValue(keyCheck(key), `${path}.${key}`);
    check(entry, `${path}.${key}`);
  }
}

/** Validate the original v2 core; newer optional fields may be filled by mergeState. */
export function validateBackupState(value: unknown): Partial<CCRCalendarState> {
  object(value, '근무표');
  requireValue(value.version === 2, 'version (2 필요)');
  for (const key of ['selectedYear', 'selectedMonthIndex', 'startWithNight', 'dayTeams', 'cTeams', 'materialRule', 'cTeamExcludeMode', 'offDays', 'overrides', 'comments', 'ui', 'updatedAt']) {
    requireValue(Object.prototype.hasOwnProperty.call(value, key), key);
  }
  fields(value, '근무표', {
    selectedYear: v => isNumber(v) && Number.isInteger(v) && Number(v) >= 1900 && Number(v) <= 9999,
    selectedMonthIndex: v => isPointer(v) && Number(v) < 12,
    startWithNight: isBoolean, saturdayDefaultOff: isBoolean, selectedCTeamKey: isTeam,
    cTeamExcludeMode: v => ['always', 'nightOnly', 'none'].includes(String(v)),
    updatedAt: v => isString(v) && Number.isFinite(Date.parse(String(v))),
  });
  for (const [key, teamKeys] of [['dayTeams', ['conveyor', 'robot', 'main']], ['cTeams', ['A', 'B', 'C', 'D', 'E']]] as const) {
    const teams = value[key]; object(teams, key);
    for (const teamKey of teamKeys) {
      const team = teams[teamKey]; object(team, `${key}.${teamKey}`);
      requireValue(isString(team.label) && isNames(team.members), `${key}.${teamKey}`);
      if ('departments' in team) records(team.departments, `${key}.${teamKey}.departments`, k => ['conveyor', 'robot', 'main'].includes(k), (v, p) => requireValue(isNames(v), p));
    }
  }
  const scalarMaps: Record<string, [(key: string) => boolean, (value: unknown) => boolean]> = {
    offDays: [isDateKey, isBoolean], saturdayOvertime: [isDateKey, isBoolean], comments: [isDateKey, isString],
    monthMemo: [isMonthKey, isString], monthStartWithNight: [isMonthKey, isBoolean],
    monthCTeamKeys: [isMonthKey, isTeam], monthCTeamKeyOverrides: [isMonthKey, isBoolean],
    monthCTeams: [isMonthKey, isNames], monthStartPointer: [isMonthKey, isPointer],
  };
  for (const [key, [keyCheck, check]] of Object.entries(scalarMaps)) {
    if (key in value) records(value[key], key, keyCheck, (v, p) => requireValue(check(v), p));
  }
  records(value.overrides, 'overrides', isDateKey, (entry, path) => {
    object(entry, path);
    fields(entry, path, {
      am: isString, pm: isString, presetAm: isString, presetPm: isString, isOff: isBoolean,
      cTeamText: isString, materialWorker: isString, isSaturdayOvertime: isBoolean,
      comment: isString, holidayName: isString, weekTeamLabel: isString,
      specialWorkLabel: isString, userComment: isString,
    });
  });
  if ('monthShiftStartPointer' in value) records(value.monthShiftStartPointer, 'monthShiftStartPointer', isMonthKey, (entry, path) => {
    object(entry, path); fields(entry, path, { day: isPointer, night: isPointer });
  });
  if ('monthStartAnchors' in value) records(value.monthStartAnchors, 'monthStartAnchors', isMonthKey, (entry, path) => {
    records(entry, path, k => ['day', 'night'].includes(k), (anchor, anchorPath) => {
      object(anchor, anchorPath);
      requireValue(isString(anchor.dateKey) && isDateKey(String(anchor.dateKey)) && ['day', 'night'].includes(String(anchor.shift)) && isString(anchor.am) && isString(anchor.pm), anchorPath);
    });
  });
  const material = value.materialRule; object(material, 'materialRule');
  fields(material, 'materialRule', { enabled: isBoolean, excludeOnDayShift: isBoolean, mode: v => ['fixed', 'date', 'rotation'].includes(String(v)), fixedWorkerName: isString, rotationOrder: isNames });
  if ('dateWorkers' in material) records(material.dateWorkers, 'materialRule.dateWorkers', isDateKey, (v, p) => requireValue(isString(v), p));
  for (const key of ['sealerRotation', 'twoWeekTeamRotation']) {
    if (!(key in value)) continue;
    const rotation = value[key]; object(rotation, key);
    fields(rotation, key, { enabled: isBoolean, startDate: v => isString(v) && (v === '' || isDateKey(String(v))), teams: isNames, intervalDays: v => isPointer(v) && Number(v) > 0 });
  }
  const ui = value.ui; object(ui, 'ui');
  fields(ui, 'ui', { darkMode: isBoolean, themeColor: isString, pdfScale: isNumber, viewMode: v => ['month', 'year'].includes(String(v)) });
  if ('serverSave' in value) {
    const server = value.serverSave; object(server, 'serverSave');
    fields(server, 'serverSave', { saveKey: isString, updatedAt: isString, revision: isPointer });
  }
  return value as Partial<CCRCalendarState>;
}
