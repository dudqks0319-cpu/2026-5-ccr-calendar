import type {
  CCRCalendarState,
  CalendarDay,
  CTeamExcludeMode,
  CTeamKey,
  MaterialRule,
  MonthStartAnchor,
  MonthSchedule,
  ShiftStartType,
  TeamKey,
} from '../types/ccr.js';
import { getDaysInMonth, toDateKey, toMonthKey } from '../utils/date.js';
import { buildBaseRotation } from './buildBaseRotation.js';
import { getMaterialWorker } from './getMaterialWorker.js';
import { getSealerTeam } from './getSealerTeam.js';

type PickContext = {
  isNight: boolean;
  selectedCTeamMembers: string[];
  materialWorker: string;
  cTeamExcludeMode: CTeamExcludeMode;
  materialRule: MaterialRule;
  additionalExcludedNames?: string[];
};

type GeneratedMonth = MonthSchedule & {
  finalPointers: Record<ShiftStartType, number>;
  finalTeamStates: Record<ShiftStartType, TeamRotationState>;
};

const HOLIDAY_LABELS = ['노동절', '어린이날', '석가탄신일', '지방선거', '현충일'];
const MONTH_CARRY_LOOKBACK_LIMIT = 36;
const TEAM_ROTATION_ORDER: TeamKey[] = ['main', 'conveyor', 'robot'];

type TeamRotationState = {
  startTeamIndex: number;
  memberPointers: Record<TeamKey, number>;
  pendingWorkerName?: string;
  pendingTeamKey?: TeamKey;
};

function normalizeDate(dateKey: string) {
  const date = new Date(dateKey);
  date.setHours(0, 0, 0, 0);
  return date;
}

export function isNightWeek(
  day: number,
  firstDayOfMonthWeekday: number,
  startWithNight: boolean,
) {
  const weekIndex = Math.floor((day + firstDayOfMonthWeekday - 1) / 7);
  return startWithNight ? weekIndex % 2 === 0 : weekIndex % 2 === 1;
}

export function shouldExcludeWorker(workerNameToCheck: string, context: PickContext) {
  if (!workerNameToCheck) return true;
  if (context.additionalExcludedNames?.includes(workerNameToCheck)) return true;

  if (
    context.materialRule.enabled &&
    context.materialRule.excludeOnDayShift &&
    !context.isNight &&
    workerNameToCheck === context.materialWorker
  ) {
    return true;
  }

  if (context.cTeamExcludeMode === 'always') {
    return context.selectedCTeamMembers.includes(workerNameToCheck);
  }

  if (context.cTeamExcludeMode === 'nightOnly' && context.isNight) {
    return context.selectedCTeamMembers.includes(workerNameToCheck);
  }

  return false;
}

export function pickNextWorker(rotation: string[], pointer: number, context: PickContext) {
  if (rotation.length === 0) {
    throw new Error('근무자 순번표가 비어 있습니다.');
  }

  let attempts = 0;
  let currentPointer = pointer;

  while (attempts < rotation.length) {
    const workerName = rotation[currentPointer % rotation.length];
    currentPointer += 1;

    if (!shouldExcludeWorker(workerName, context)) {
      return {
        workerName,
        nextPointer: currentPointer,
      };
    }

    attempts += 1;
  }

  return {
    workerName: '',
    nextPointer: currentPointer,
  };
}

function getWorkerPointer(rotation: string[], workerName: string) {
  const index = rotation.findIndex((worker) => worker === workerName);
  return index >= 0 ? index : null;
}

function normalizeModulo(value: number, length: number) {
  if (length <= 0) return 0;
  return ((value % length) + length) % length;
}

function createEmptyTeamPointers(): Record<TeamKey, number> {
  return {
    conveyor: 0,
    robot: 0,
    main: 0,
  };
}

function getTeamMembers(dayTeams: CCRCalendarState['dayTeams'], teamKey: TeamKey) {
  return dayTeams[teamKey]?.members.filter(Boolean) || [];
}

function getWorkerTeamInfo(dayTeams: CCRCalendarState['dayTeams'], workerName: string) {
  for (const teamKey of TEAM_ROTATION_ORDER) {
    const members = getTeamMembers(dayTeams, teamKey);
    const memberIndex = members.indexOf(workerName);
    if (memberIndex >= 0) {
      return {
        teamKey,
        memberIndex,
      };
    }
  }

  return null;
}

function getTeamKeyAt(index: number) {
  return TEAM_ROTATION_ORDER[normalizeModulo(index, TEAM_ROTATION_ORDER.length)];
}

function getTeamOrderIndex(teamKey: TeamKey) {
  const index = TEAM_ROTATION_ORDER.indexOf(teamKey);
  return index >= 0 ? index : 0;
}

function cloneTeamRotationState(state: TeamRotationState): TeamRotationState {
  return {
    startTeamIndex: state.startTeamIndex,
    memberPointers: {
      ...state.memberPointers,
    },
    pendingWorkerName: state.pendingWorkerName,
    pendingTeamKey: state.pendingTeamKey,
  };
}

function buildTeamRotationStateFromLegacyPointer(
  dayTeams: CCRCalendarState['dayTeams'],
  pointer: number,
): TeamRotationState {
  const baseRotation = buildBaseRotation(dayTeams);
  const memberPointers = createEmptyTeamPointers();
  if (baseRotation.length === 0) {
    return {
      startTeamIndex: getTeamOrderIndex('main'),
      memberPointers,
    };
  }

  for (let index = 0; index < pointer; index += 1) {
    const workerName = baseRotation[normalizeModulo(index, baseRotation.length)];
    const teamInfo = getWorkerTeamInfo(dayTeams, workerName);
    if (!teamInfo) continue;
    memberPointers[teamInfo.teamKey] += 1;
  }

  const pointerWorker = baseRotation.length > 0
    ? baseRotation[normalizeModulo(pointer, baseRotation.length)]
    : '';
  const pointerTeam = pointerWorker ? getWorkerTeamInfo(dayTeams, pointerWorker)?.teamKey : undefined;

  return {
    startTeamIndex: getTeamOrderIndex(pointerTeam || 'main'),
    memberPointers,
  };
}

function encodeLegacyPointerFromTeamState(
  dayTeams: CCRCalendarState['dayTeams'],
  state: TeamRotationState,
) {
  const baseRotation = buildBaseRotation(dayTeams);
  if (state.pendingWorkerName) {
    return getWorkerPointer(baseRotation, state.pendingWorkerName) ?? 0;
  }
  const startTeam = getTeamKeyAt(state.startTeamIndex);
  const members = getTeamMembers(dayTeams, startTeam);
  const workerName = members[normalizeModulo(state.memberPointers[startTeam], members.length)];
  return workerName ? getWorkerPointer(baseRotation, workerName) ?? 0 : 0;
}

function pickNextTeamWorker(
  dayTeams: CCRCalendarState['dayTeams'],
  teamKey: TeamKey,
  pointer: number,
  context: PickContext,
) {
  const members = getTeamMembers(dayTeams, teamKey);
  if (members.length === 0) {
    return {
      workerName: '',
      nextMemberPointer: pointer,
    };
  }

  let attempts = 0;
  let currentPointer = pointer;

  while (attempts < members.length) {
    const workerName = members[normalizeModulo(currentPointer, members.length)];
    currentPointer += 1;

    if (!shouldExcludeWorker(workerName, context)) {
      return {
        workerName,
        nextMemberPointer: currentPointer,
      };
    }

    attempts += 1;
  }

  return {
    workerName: '',
    nextMemberPointer: currentPointer,
  };
}

function pickNextAssignableTeamWorker(
  dayTeams: CCRCalendarState['dayTeams'],
  preferredTeamIndex: number,
  rotationState: TeamRotationState,
  context: PickContext,
) {
  for (let teamOffset = 0; teamOffset < TEAM_ROTATION_ORDER.length; teamOffset += 1) {
    const teamKey = getTeamKeyAt(preferredTeamIndex + teamOffset);
    const result = pickNextTeamWorker(
      dayTeams,
      teamKey,
      rotationState.memberPointers[teamKey],
      context,
    );

    if (result.workerName) {
      return {
        ...result,
        teamKey,
      };
    }

    rotationState.memberPointers[teamKey] = result.nextMemberPointer;
  }

  return {
    workerName: '',
    nextMemberPointer: rotationState.memberPointers[getTeamKeyAt(preferredTeamIndex)],
    teamKey: getTeamKeyAt(preferredTeamIndex),
  };
}

function applyAssignedWorkerToTeamState(
  state: TeamRotationState,
  dayTeams: CCRCalendarState['dayTeams'],
  workerName: string,
  fallbackTeamKey: TeamKey,
) {
  const teamInfo = getWorkerTeamInfo(dayTeams, workerName);
  const teamKey = teamInfo?.teamKey || fallbackTeamKey;
  state.memberPointers[teamKey] = teamInfo
    ? teamInfo.memberIndex + 1
    : state.memberPointers[teamKey];
  return teamKey;
}

function getMonthIndexNumber(year: number, monthIndex: number) {
  return year * 12 + monthIndex;
}

function parseMonthKey(monthKey: string) {
  const [year, month] = monthKey.split('-').map(Number);
  if (!year || !month) return null;
  return {
    year,
    monthIndex: month - 1,
    value: getMonthIndexNumber(year, month - 1),
  };
}

function getPreviousMonth(year: number, monthIndex: number) {
  if (monthIndex === 0) {
    return {
      year: year - 1,
      monthIndex: 11,
    };
  }

  return {
    year,
    monthIndex: monthIndex - 1,
  };
}

function rotateCTeamKey(baseKey: CTeamKey, monthOffset: number): CTeamKey {
  const keys: CTeamKey[] = ['A', 'B', 'C', 'D', 'E'];
  const baseIndex = keys.indexOf(baseKey);
  if (baseIndex < 0) return baseKey;
  const nextIndex = ((baseIndex + monthOffset) % keys.length + keys.length) % keys.length;
  return keys[nextIndex];
}

function matchCTeamKeyByMembers(state: CCRCalendarState, members: string[]) {
  if (members.length === 0) return '';
  return (Object.keys(state.cTeams) as CTeamKey[]).find((teamKey) => {
    const teamMembers = state.cTeams[teamKey]?.members.filter(Boolean) || [];
    return teamMembers.length === members.length && teamMembers.every((member, index) => member === members[index]);
  }) || '';
}

function getAutoMonthCTeamKey(
  state: CCRCalendarState,
  year: number,
  monthIndex: number,
): CTeamKey {
  const targetValue = getMonthIndexNumber(year, monthIndex);
  const anchors = Object.entries(state.monthCTeamKeys)
    .map(([monthKey, teamKey]) => {
      const parsed = parseMonthKey(monthKey);
      return parsed && teamKey ? { ...parsed, teamKey } : null;
    })
    .filter((item): item is { year: number; monthIndex: number; value: number; teamKey: CTeamKey } => Boolean(item))
    .filter((item) => item.value <= targetValue)
    .sort((left, right) => right.value - left.value);

  const nearestAnchor = anchors[0];
  if (!nearestAnchor) return state.selectedCTeamKey;

  return rotateCTeamKey(nearestAnchor.teamKey, targetValue - nearestAnchor.value);
}

export function getCTeamText(dateKey: string, state: CCRCalendarState) {
  const override = state.overrides[dateKey];
  if (override?.cTeamText) return override.cTeamText;
  const [year, month] = dateKey.slice(0, 7).split('-').map(Number);
  if (!year || !month) return '';
  return getMonthCTeamMembers(state, year, month - 1).join(', ');
}

function parseCTeamText(value: string) {
  return value
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function getMonthCTeamMembers(
  state: CCRCalendarState,
  year: number,
  monthIndex: number,
) {
  const monthKey = toMonthKey(year, monthIndex);
  const monthCTeamKey = state.monthCTeamKeys[monthKey];
  if (monthCTeamKey) return state.cTeams[monthCTeamKey]?.members.filter(Boolean) || [];
  const monthMembers = state.monthCTeams[monthKey];
  if (monthMembers?.length) return monthMembers.filter(Boolean);
  return state.cTeams[getAutoMonthCTeamKey(state, year, monthIndex)]?.members.filter(Boolean) || [];
}

export function getMonthCTeamKey(
  state: CCRCalendarState,
  year: number,
  monthIndex: number,
): CTeamKey | '' {
  const monthKey = toMonthKey(year, monthIndex);
  const savedKey = state.monthCTeamKeys[monthKey];
  if (savedKey) return savedKey;

  const monthMembers = state.monthCTeams[monthKey]?.filter(Boolean);
  if (monthMembers?.length) {
    const matched = matchCTeamKeyByMembers(state, monthMembers);
    return matched || '';
  }

  return getAutoMonthCTeamKey(state, year, monthIndex);
}

export function getDateCTeamMembers(
  dateKey: string,
  state: CCRCalendarState,
  year: number,
  monthIndex: number,
) {
  const overrideText = state.overrides[dateKey]?.cTeamText;
  if (overrideText) return parseCTeamText(overrideText);
  return getMonthCTeamMembers(state, year, monthIndex);
}

export function isDateOff(dateKey: string, dayOfWeek: number, state: CCRCalendarState) {
  const override = state.overrides[dateKey];
  const overrideValue = override?.isOff;
  const isSaturdayOvertime =
    dayOfWeek === 6 &&
    (override?.isSaturdayOvertime ?? state.saturdayOvertime[dateKey]) === true;
  const offDayValue = state.offDays[dateKey];
  if (typeof overrideValue === 'boolean') return overrideValue;
  if (isSaturdayOvertime) return false;
  if (offDayValue === true) return true;
  if (dayOfWeek === 0) return true;
  if (dayOfWeek === 6 && state.saturdayDefaultOff) return true;
  return false;
}

export function getMonthStartWithNight(
  state: CCRCalendarState,
  year: number,
  monthIndex: number,
) {
  return state.monthStartWithNight[toMonthKey(year, monthIndex)] ?? state.startWithNight;
}

export function getTwoWeekTeamLabel(dateKey: string, state: CCRCalendarState) {
  const rotation = state.twoWeekTeamRotation;
  if (!rotation.enabled || rotation.teams.length === 0) return '';
  const target = normalizeDate(dateKey);
  const start = normalizeDate(rotation.startDate);
  const diffDays = Math.floor((target.getTime() - start.getTime()) / 86_400_000);
  if (diffDays < 0) return '';
  const index = Math.floor(diffDays / rotation.intervalDays) % rotation.teams.length;
  return rotation.teams[index] || '';
}

function getDayLabels(
  dateKey: string,
  dayOfWeek: number,
  isNight: boolean,
  isSaturdayOvertime: boolean,
  state: CCRCalendarState,
) {
  const override = state.overrides[dateKey];
  const legacyComment = override?.comment || '';
  const storedComment = state.comments[dateKey] || '';
  const isLegacyHoliday = HOLIDAY_LABELS.includes(legacyComment);
  const isLegacyWeekTeam = state.twoWeekTeamRotation.teams.includes(legacyComment);
  const isLegacySpecialWork = legacyComment === '생산특근';
  const holidayName = override?.holidayName || (isLegacyHoliday ? legacyComment : '');
  const computedWeekTeamLabel =
    dayOfWeek === 1 && isNight ? getTwoWeekTeamLabel(dateKey, state) : '';
  const weekTeamLabel =
    override?.weekTeamLabel || (isLegacyWeekTeam ? legacyComment : computedWeekTeamLabel);
  const specialWorkLabel =
    override?.specialWorkLabel || (isLegacySpecialWork ? legacyComment : isSaturdayOvertime ? '생산특근' : '');
  const userComment =
    override?.userComment ||
    storedComment ||
    (!isLegacyHoliday && !isLegacyWeekTeam && !isLegacySpecialWork ? legacyComment : '');
  const comment = holidayName || specialWorkLabel || weekTeamLabel || userComment;

  return {
    holidayName,
    weekTeamLabel,
    specialWorkLabel,
    userComment,
    comment,
  };
}

export function generateMonthSchedule(
  state: CCRCalendarState,
  year = state.selectedYear,
  monthIndex = state.selectedMonthIndex,
): MonthSchedule {
  const { finalPointers: _finalPointers, ...schedule } = generateMonthScheduleWithPointers(
    state,
    year,
    monthIndex,
  );
  return schedule;
}

function getInitialShiftStates(
  state: CCRCalendarState,
  year: number,
  monthIndex: number,
  depth: number,
) {
  const monthKey = toMonthKey(year, monthIndex);
  const legacyPointer = state.monthStartPointer[monthKey];
  const explicitShiftPointer = state.monthShiftStartPointer[monthKey];
  const hasDayPointer = typeof explicitShiftPointer?.day === 'number' || typeof legacyPointer === 'number';
  const hasNightPointer = typeof explicitShiftPointer?.night === 'number' || typeof legacyPointer === 'number';

  if ((hasDayPointer && hasNightPointer) || depth >= MONTH_CARRY_LOOKBACK_LIMIT) {
    return {
      day: buildTeamRotationStateFromLegacyPointer(
        state.dayTeams,
        explicitShiftPointer?.day ?? legacyPointer ?? 0,
      ),
      night: buildTeamRotationStateFromLegacyPointer(
        state.dayTeams,
        explicitShiftPointer?.night ?? legacyPointer ?? 0,
      ),
    };
  }

  const previousMonth = getPreviousMonth(year, monthIndex);
  const previousSchedule = generateMonthScheduleWithPointers(
    state,
    previousMonth.year,
    previousMonth.monthIndex,
    depth + 1,
  );

  return {
    day:
      typeof explicitShiftPointer?.day === 'number' || typeof legacyPointer === 'number'
        ? buildTeamRotationStateFromLegacyPointer(
            state.dayTeams,
            explicitShiftPointer?.day ?? legacyPointer ?? 0,
          )
        : cloneTeamRotationState(previousSchedule.finalTeamStates.day),
    night:
      typeof explicitShiftPointer?.night === 'number' || typeof legacyPointer === 'number'
        ? buildTeamRotationStateFromLegacyPointer(
            state.dayTeams,
            explicitShiftPointer?.night ?? legacyPointer ?? 0,
          )
        : cloneTeamRotationState(previousSchedule.finalTeamStates.night),
  };
}

function generateMonthScheduleWithPointers(
  state: CCRCalendarState,
  year = state.selectedYear,
  monthIndex = state.selectedMonthIndex,
  depth = 0,
): GeneratedMonth {
  const daysInMonth = getDaysInMonth(year, monthIndex);
  const firstDayOfMonthWeekday = new Date(year, monthIndex, 1).getDay();
  const monthKey = toMonthKey(year, monthIndex);
  const startWithNight = getMonthStartWithNight(state, year, monthIndex);
  const days: CalendarDay[] = [];
  const initialShiftStates = getInitialShiftStates(state, year, monthIndex, depth);
  let dayRotationState = cloneTeamRotationState(initialShiftStates.day);
  let nightRotationState = cloneTeamRotationState(initialShiftStates.night);
  const shiftBlockCounts: Record<ShiftStartType, number> = {
    day: 0,
    night: 0,
  };
  const monthStartAnchors = state.monthStartAnchors[monthKey] || {};
  let lastWorkShift: ShiftStartType | null = null;

  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateKey = toDateKey(year, monthIndex, day);
    const date = new Date(year, monthIndex, day);
    const dayOfWeek = date.getDay();
    const isNight = isNightWeek(day, firstDayOfMonthWeekday, startWithNight);
    const override = state.overrides[dateKey];
    const isSaturdayOvertime =
      dayOfWeek === 6 &&
      (override?.isSaturdayOvertime ?? state.saturdayOvertime[dateKey]) === true;
    const isOff = isDateOff(dateKey, dayOfWeek, state);
    const isManualOff = override?.isOff === true || state.offDays[dateKey] === true;
    const materialWorker =
      override?.materialWorker || state.materialRule.dateWorkers[dateKey] || getMaterialWorker(dateKey, state);
    const sealerTeam = getSealerTeam(dateKey, state.sealerRotation);
    const labels = getDayLabels(dateKey, dayOfWeek, isNight, isSaturdayOvertime, state);
    const cTeamText = isNight ? getCTeamText(dateKey, state) : '';
    const selectedCTeamMembers = getDateCTeamMembers(dateKey, state, year, monthIndex);

    if (isOff) {
      days.push({
        dateKey,
        day,
        dayOfWeek,
        isOff: true,
        isManualOff,
        isNight,
        am: 'OFF',
        pm: 'OFF',
        cTeamText,
        materialWorker: !isNight ? materialWorker : '',
        isSaturdayOvertime,
        sealerTeam,
        comment: labels.comment,
        holidayName: labels.holidayName,
        weekTeamLabel: labels.weekTeamLabel,
        specialWorkLabel: labels.specialWorkLabel,
        userComment: labels.userComment,
      });
      continue;
    }

    const shiftType: ShiftStartType = isNight ? 'night' : 'day';
    const isNewShiftBlock = lastWorkShift !== shiftType;
    if (isNewShiftBlock) {
      shiftBlockCounts[shiftType] += 1;
      lastWorkShift = shiftType;
    }

    const currentShiftState = isNight ? nightRotationState : dayRotationState;
    const nextShiftState = cloneTeamRotationState(currentShiftState);
    const pickContext: PickContext = {
      isNight,
      selectedCTeamMembers,
      materialWorker,
      cTeamExcludeMode: state.cTeamExcludeMode,
      materialRule: state.materialRule,
    };
    const startAnchor = monthStartAnchors[shiftType];
    const isStartAnchorDate =
      startAnchor?.dateKey === dateKey && Boolean(startAnchor.am && startAnchor.pm);
    let am = '';
    let pm = '';

    if (isStartAnchorDate) {
      am = startAnchor?.am || '';
      pm = startAnchor?.pm || '';
      const amTeamKey = applyAssignedWorkerToTeamState(
        nextShiftState,
        state.dayTeams,
        am,
        getTeamKeyAt(nextShiftState.startTeamIndex),
      );
      const pmTeamKey = applyAssignedWorkerToTeamState(
        nextShiftState,
        state.dayTeams,
        pm,
        getTeamKeyAt(getTeamOrderIndex(amTeamKey) + 1),
      );
      nextShiftState.pendingWorkerName = pm || undefined;
      nextShiftState.pendingTeamKey = pm ? pmTeamKey : undefined;
      nextShiftState.startTeamIndex = getTeamOrderIndex(pmTeamKey);
    } else {
      const shouldUsePresetAssignment =
        shiftBlockCounts[shiftType] === 1 &&
        !(startAnchor?.dateKey && dateKey >= startAnchor.dateKey);
      const amTeamKey = getTeamKeyAt(nextShiftState.startTeamIndex);
      const manualAm = override?.am || '';
      const presetAm = shouldUsePresetAssignment ? override?.presetAm || '' : '';
      const canUsePresetAm = Boolean(presetAm) && !shouldExcludeWorker(presetAm, pickContext);
      const pendingAm = nextShiftState.pendingWorkerName || '';
      const pendingAmTeamKey =
        nextShiftState.pendingTeamKey || getWorkerTeamInfo(state.dayTeams, pendingAm)?.teamKey || amTeamKey;
      const canUsePendingAm = Boolean(pendingAm) && !shouldExcludeWorker(pendingAm, pickContext);
      let usedAmTeamKey: TeamKey;

      if (manualAm) {
        am = manualAm;
        usedAmTeamKey = applyAssignedWorkerToTeamState(nextShiftState, state.dayTeams, am, amTeamKey);
      } else if (canUsePresetAm) {
        am = presetAm;
        usedAmTeamKey = applyAssignedWorkerToTeamState(nextShiftState, state.dayTeams, am, amTeamKey);
      } else if (canUsePendingAm) {
        am = pendingAm;
        usedAmTeamKey = pendingAmTeamKey;
      } else {
        const autoAm = pickNextAssignableTeamWorker(
          state.dayTeams,
          nextShiftState.startTeamIndex,
          nextShiftState,
          pickContext,
        );
        am = autoAm.workerName;
        usedAmTeamKey = autoAm.teamKey;
        nextShiftState.memberPointers[autoAm.teamKey] = autoAm.nextMemberPointer;
      }

      delete nextShiftState.pendingWorkerName;
      delete nextShiftState.pendingTeamKey;

      const pmTeamKey = getTeamKeyAt(getTeamOrderIndex(usedAmTeamKey) + 1);
      const overridePmContext = {
        ...pickContext,
        additionalExcludedNames: am ? [am] : [],
      };
      const manualPm = override?.pm || '';
      const presetPm = shouldUsePresetAssignment ? override?.presetPm || '' : '';
      const canUsePresetPm = Boolean(presetPm) && !shouldExcludeWorker(presetPm, overridePmContext);
      let usedPmTeamKey: TeamKey;

      if (manualPm) {
        pm = manualPm;
        usedPmTeamKey = applyAssignedWorkerToTeamState(nextShiftState, state.dayTeams, pm, pmTeamKey);
      } else if (canUsePresetPm) {
        pm = presetPm;
        usedPmTeamKey = applyAssignedWorkerToTeamState(nextShiftState, state.dayTeams, pm, pmTeamKey);
      } else {
        const autoPm = pickNextAssignableTeamWorker(
          state.dayTeams,
          getTeamOrderIndex(pmTeamKey),
          nextShiftState,
          overridePmContext,
        );
        pm = autoPm.workerName;
        usedPmTeamKey = autoPm.teamKey;
        nextShiftState.memberPointers[autoPm.teamKey] = autoPm.nextMemberPointer;
      }

      nextShiftState.pendingWorkerName = pm || undefined;
      nextShiftState.pendingTeamKey = pm ? usedPmTeamKey : undefined;
      nextShiftState.startTeamIndex = getTeamOrderIndex(usedPmTeamKey);
    }

    days.push({
      dateKey,
      day,
      dayOfWeek,
      isOff: false,
      isManualOff: false,
      isNight,
      am,
      pm,
      cTeamText,
      materialWorker: !isNight ? materialWorker : '',
      isSaturdayOvertime,
      sealerTeam,
      comment: labels.comment,
      holidayName: labels.holidayName,
      weekTeamLabel: labels.weekTeamLabel,
      specialWorkLabel: labels.specialWorkLabel,
      userComment: labels.userComment,
    });

    if (isNight) {
      nightRotationState = nextShiftState;
    } else {
      dayRotationState = nextShiftState;
    }
  }

  return {
    year,
    monthIndex,
    firstDayOfMonthWeekday,
    days,
    finalPointers: {
      day: encodeLegacyPointerFromTeamState(state.dayTeams, dayRotationState),
      night: encodeLegacyPointerFromTeamState(state.dayTeams, nightRotationState),
    },
    finalTeamStates: {
      day: dayRotationState,
      night: nightRotationState,
    },
  };
}

export function findMonthStartPointerForAnchors(
  state: CCRCalendarState,
  year: number,
  monthIndex: number,
  anchors: MonthStartAnchor[],
) {
  const baseRotation = buildBaseRotation(state.dayTeams);
  const validAnchors = anchors.filter((anchor) => anchor.dateKey && anchor.am && anchor.pm);
  if (baseRotation.length === 0 || validAnchors.length === 0) return null;

  const monthKey = toMonthKey(year, monthIndex);
  const scrubbedOverrides = { ...state.overrides };
  for (const anchor of validAnchors) {
    const {
      am: _am,
      pm: _pm,
      presetAm: _presetAm,
      presetPm: _presetPm,
      ...rest
    } = scrubbedOverrides[anchor.dateKey] || {};
    scrubbedOverrides[anchor.dateKey] = rest;
  }

  for (let pointer = 0; pointer < baseRotation.length; pointer += 1) {
    const candidateState: CCRCalendarState = {
      ...state,
      overrides: scrubbedOverrides,
      monthStartPointer: {
        ...state.monthStartPointer,
        [monthKey]: pointer,
      },
      monthShiftStartPointer: {
        ...state.monthShiftStartPointer,
        [monthKey]: {
          ...state.monthShiftStartPointer[monthKey],
          ...Object.fromEntries(validAnchors.map((anchor) => [anchor.shift, pointer])),
        },
      },
    };
    const schedule = generateMonthSchedule(candidateState, year, monthIndex);
    const satisfiesAll = validAnchors.every((anchor) => {
      const day = schedule.days.find((item) => item.dateKey === anchor.dateKey);
      if (!day || day.isOff) return false;
      if (anchor.shift === 'night' && !day.isNight) return false;
      if (anchor.shift === 'day' && day.isNight) return false;
      return day.am === anchor.am && day.pm === anchor.pm;
    });

    if (satisfiesAll) return pointer;
  }

  return null;
}
