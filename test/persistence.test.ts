import assert from 'node:assert/strict';
import test from 'node:test';
import { writeStateToFileHandle, type CCRFileHandle } from '../src/logic/filePersistence.js';
import { generateMonthSchedule } from '../src/logic/generateMonthSchedule.js';
import { mergeState, parseBackupText, preserveStateBeforeRestore, resetDateToDefaults } from '../src/logic/storage.js';

test('자동/수동 파일 저장은 완료까지 직렬화하고 마지막 편집을 남긴다', async () => {
  let opened = 0, contents = '', release!: () => void, started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const handle: CCRFileHandle = {
    name: 'calendar.json', async getFile() { return new File([contents], 'calendar.json'); },
    async createWritable() {
      const index = ++opened; let ownContents = '';
      return { async write(data) { ownContents = data; if (index === 1) { started(); await gate; } }, async close() { contents = ownContents; } };
    },
  };
  const state = mergeState({ version: 2 });
  const first = writeStateToFileHandle(handle, { ...state, monthMemo: { '2027-01': 'old' } });
  await ready;
  const second = writeStateToFileHandle(handle, { ...state, monthMemo: { '2027-01': 'new' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(opened, 1);
  release(); await Promise.all([first, second]);
  assert.equal(JSON.parse(contents).monthMemo['2027-01'], 'new');
});

test('실패한 파일 쓰기 후에도 다음 저장을 실행한다', async () => {
  let opened = 0, aborted = false, saved = false;
  const handle: CCRFileHandle = {
    name: 'calendar.json', async getFile() { return new File([], 'calendar.json'); },
    async createWritable() {
      const index = ++opened;
      return { async write() { if (index === 1) throw new Error('disk failure'); }, async close() { saved = true; }, async abort() { aborted = true; } };
    },
  };
  const state = mergeState({ version: 2 });
  await assert.rejects(writeStateToFileHandle(handle, state), /disk failure/);
  await writeStateToFileHandle(handle, state);
  assert.equal(aborted, true); assert.equal(saved, true);
});

test('프리셋 날짜 기본값 복원 결과는 새로고침과 백업 왕복 후에도 같다', () => {
  const state = mergeState({ version: 2 });
  state.overrides['2026-06-03'] = { isOff: false, am: '사용자', comment: '수정' };
  state.comments['2026-06-03'] = '수정 메모';
  const reset = resetDateToDefaults(state, '2026-06-03');
  const restored = parseBackupText(JSON.stringify(reset));
  const day = (value: typeof state) => generateMonthSchedule(value, 2026, 5).days.find(entry => entry.dateKey === '2026-06-03');
  assert.equal(day(reset)?.isOff, true);
  assert.deepEqual(day(reset), day(restored));
  assert.equal(reset.comments['2026-06-03'], undefined);
  assert.equal(state.comments['2026-06-03'], '수정 메모');
});

test('프리셋 없는 날짜 기본값 복원은 해당 날짜의 사용자 수정만 제거한다', () => {
  const state = mergeState({ version: 2, comments: { '2027-01-04': 'remove', '2027-01-05': 'keep' }, overrides: { '2027-01-04': { isOff: true } } });
  const reset = resetDateToDefaults(state, '2027-01-04');
  const restored = parseBackupText(JSON.stringify(reset));
  assert.equal(restored.overrides['2027-01-04'], undefined);
  assert.equal(restored.comments['2027-01-04'], undefined);
  assert.equal(restored.comments['2027-01-05'], 'keep');
});

test('불완전 백업과 잘못된 중첩 필드는 복원 전에 거부한다', () => {
  assert.throws(() => parseBackupText('{"version":2}'), /백업 검증 실패/);
  const state = mergeState({ version: 2 });
  for (const invalid of [
    { ...state, dayTeams: { ...state.dayTeams, conveyor: null } },
    { ...state, overrides: { '2027-01-04': { isOff: 'false' } } },
    { ...state, monthStartPointer: { '2027-01': -1 } },
    { ...state, offDays: { '2027-02-30': true } },
    { ...state, ui: null },
  ]) assert.throws(() => parseBackupText(JSON.stringify(invalid)), /백업 검증 실패/);
});

test('새 기능 필드가 없는 기존 version 2 백업도 보존하며 불러온다', () => {
  const legacy: Record<string, unknown> = structuredClone(mergeState({ version: 2, comments: { '2026-05-04': 'legacy note' } }));
  for (const key of ['monthStartWithNight', 'monthCTeamKeys', 'monthCTeamKeyOverrides', 'monthCTeams', 'monthStartPointer', 'monthShiftStartPointer', 'monthStartAnchors', 'saturdayDefaultOff', 'serverSave', 'twoWeekTeamRotation']) delete legacy[key];
  const restored = parseBackupText(JSON.stringify(legacy));
  assert.equal(restored.comments['2026-05-04'], 'legacy note');
  assert.ok(restored.monthStartAnchors); assert.ok(restored.serverSave);
});

test('복원 전 원본을 보관하고 저장 공간 부족 시 복원을 중단한다', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const saved = new Map<string, string>();
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem(key: string, value: string) { saved.set(key, value); } } });
    const state = mergeState({ version: 2, comments: { '2027-01-04': 'preserve me' } });
    preserveStateBeforeRestore(state);
    assert.equal(JSON.parse([...saved.values()][0]).comments['2027-01-04'], 'preserve me');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { setItem() { throw new Error('quota'); } } });
    assert.throws(() => preserveStateBeforeRestore(state), /복원 전 백업을 보관하지 못했습니다/);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
