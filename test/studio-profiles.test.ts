import { expect, test } from 'vitest';
// @ts-expect-error The same plain JS profile logic is loaded directly by Studio.
import { attach, bindProfile, disconnect, restoreProfiles } from '../ui/studio/src/profiles.js';

const one = {
  provider: 'chatgpt',
  accountId: 'local-id',
  accountLabel: 'Local user name',
  revision: 1,
  model: 'fast',
  models: [{ id: 'fast' }, { id: 'other' }],
};
const ollama = { provider: 'ollama', model: 'small', models: [{ id: 'small' }] };
const profiles = [
  { id: 'a', ids: ['login'] },
  { id: 'b', ids: [] },
];

test('Profiles share the first chosen model without sharing later edits', () => {
  const started = restoreProfiles(profiles, one);
  const a = { ...started.profiles[0], prompt: 'Only A', include: true };
  expect(started.profiles[1].models.chatgpt).toBe('fast');
  expect(started.profiles[1].prompt).toBeUndefined();
  expect(JSON.stringify(started.profiles)).not.toContain(one.accountLabel);
  const resumed = restoreProfiles([a, started.profiles[1]], { ...one, model: 'other' });
  expect(resumed.profiles[0]).toMatchObject({
    prompt: 'Only A',
    include: false,
    models: { chatgpt: 'other' },
  });
  expect(resumed.profiles[1].models.chatgpt).toBe('fast');
});

test('Switching a revision, account or provider never pre-fills its outgoing draft', () => {
  const started = restoreProfiles(profiles, one);
  const a = { ...started.profiles[0], prompt: 'Only A', include: true };
  for (const other of [{ ...one, revision: 2 }, { ...one, accountId: 'new-id' }, ollama]) {
    const resumed = restoreProfiles([a], other);
    expect(resumed.accounts.a).toBeUndefined();
    expect(resumed.profiles[0].include).toBe(false);
    expect(bindProfile(a, other)).toMatchObject({
      prompt: '',
      privateDraft: 'Only A',
      include: false,
      ids: [],
    });
    const accounts = attach(started.accounts, 'b', other);
    expect(accounts.b).toBe(other);
    expect(accounts.a).toBe(other === ollama ? one : undefined);
  }
  expect(disconnect({ ...started.accounts, c: ollama }, one)).toEqual({ c: ollama });
});

test('Legacy drafts, anonymous bridge sessions and external CLI credentials need fresh consent', () => {
  const old = { id: 'a', prompt: 'Private draft', include: true, ids: ['login'] };
  expect(restoreProfiles([old], one).accounts).toEqual({});
  for (const candidate of [
    { ...one, accountId: undefined, port: '4317' },
    { ...one, provider: 'codex', accountId: undefined },
    { ...one, provider: 'claude', accountId: undefined },
  ]) {
    const saved = { ...bindProfile(profiles[0], candidate), prompt: old.prompt };
    expect(restoreProfiles([saved], candidate).accounts.a).toBeUndefined();
    expect(bindProfile(saved, candidate).prompt).toBe('');
  }
  const original = bindProfile(profiles[0], { ...ollama, port: '4317' });
  const changed = restoreProfiles([{ ...original, prompt: old.prompt }], { ...ollama, port: '4318' });
  expect(changed.accounts.a).toBeUndefined();
});
