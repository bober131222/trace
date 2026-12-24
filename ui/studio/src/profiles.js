// Persist only a provider reference. The account label and model catalogue
// belong to the verified session and stay in memory.
function destination({ provider, port, revision, accountId }) {
  return { provider, port, revision, accountId };
}

function matches(target, session) {
  return (
    target?.provider === session.provider &&
    target.port === session.port &&
    target.revision === session.revision &&
    target.accountId === session.accountId
  );
}

// Only a local Ollama endpoint or a verified local ChatGPT account can
// identify the same destination after a restart. CLI credentials can change
// outside TRACE. Public Studio never receives the local account identifier.
function canResume(profile, session) {
  if (!profile.binding) return !profile.prompt;
  if (!matches(profile.binding, session)) return false;
  return (
    !profile.prompt ||
    session.provider === 'ollama' ||
    (session.provider === 'chatgpt' && !!session.accountId && Number.isSafeInteger(session.revision))
  );
}

export function bindProfile(profile, session) {
  const changing = !canResume(profile, session);
  return {
    ...profile,
    ...(changing && { ids: [], prompt: '' }),
    ...(changing && profile.prompt && { privateDraft: profile.prompt }),
    include: false,
    binding: destination(session),
    models: { ...profile.models, [session.provider]: session.model },
  };
}

export function restoreProfiles(saved, initial) {
  const accounts = {};
  const profiles = saved.map(({ include, mode, codexModel, model, ...profile }, i) => {
    if (!canResume(profile, initial)) return { ...profile, include: false };
    accounts[profile.id] = initial;
    const savedModel = profile.models?.[initial.provider];
    const restoreModel = i > 0 && initial.models.some((m) => m.id === savedModel);
    return bindProfile(profile, { ...initial, model: restoreModel ? savedModel : initial.model });
  });
  return { accounts, profiles };
}

// Only the selected profile receives the new connection. A changed ChatGPT
// session closes the other profiles using the same local connector, even if
// both accounts list the same models.
export function disconnect(accounts, session) {
  if (session.provider !== 'chatgpt') return accounts;
  return Object.fromEntries(
    Object.entries(accounts).filter(
      ([, other]) => other.provider !== 'chatgpt' || other.port !== session.port,
    ),
  );
}

export function attach(accounts, profileId, session) {
  const next = Object.fromEntries(
    Object.entries(accounts).filter(
      ([, other]) =>
        session.provider !== 'chatgpt' ||
        other.provider !== 'chatgpt' ||
        other.port !== session.port ||
        matches(other, session),
    ),
  );
  return { ...next, [profileId]: session };
}
