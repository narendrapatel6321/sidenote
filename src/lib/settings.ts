import type { ExtensionSettings, LLMProfile, PendingStudyAction } from './types';

export const SETTINGS_KEY = 'study_companion_settings_v1';
export const PENDING_ACTION_KEY = 'study_companion_pending_action';

export const LLM_PRESETS: Omit<LLMProfile, 'id' | 'apiKey'>[] = [
  {
    name: 'Gemini (AI Studio)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
  },
  {
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
  },
  {
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.5-flash',
  },
  {
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    name: 'Ollama (Local)',
    baseUrl: 'http://localhost:11434/v1',
    model: 'llama3.2',
  },
];

export function createDefaultSettings(): ExtensionSettings {
  const defaultProfile: LLMProfile = {
    id: 'profile-gemini',
    name: 'Gemini (AI Studio)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKey: '',
    model: 'gemini-2.5-flash',
  };
  return {
    profiles: [defaultProfile],
    activeProfileId: defaultProfile.id,
    autoQuiz: true,
    enableTools: true,
    popoverEnabled: true,
    retrievalMode: 'auto',
    theme: 'system',
    webSearch: {
      provider: 'exa',
      apiKey: '',
    },
    googleDrive: {
      clientId: '',
      exportMarkdownMirror: true,
    },
    unsyncedChanges: 0,
  };
}

export function getActiveProfile(settings: ExtensionSettings): LLMProfile {
  return (
    settings.profiles.find((p) => p.id === settings.activeProfileId) ||
    settings.profiles[0] || {
      id: 'fallback',
      name: 'Default',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: '',
      model: 'gemini-2.5-flash',
    }
  );
}

function hasChromeStorage(): boolean {
  return typeof chrome !== 'undefined' && !!chrome.storage?.local;
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const defaults = createDefaultSettings();
  if (!hasChromeStorage()) return defaults;
  const raw = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = raw[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
  if (!stored) return defaults;

  const profiles =
    Array.isArray(stored.profiles) && stored.profiles.length > 0
      ? stored.profiles
      : defaults.profiles;

  return {
    ...defaults,
    ...stored,
    profiles,
    activeProfileId:
      stored.activeProfileId && profiles.some((p) => p.id === stored.activeProfileId)
        ? stored.activeProfileId
        : profiles[0].id,
    webSearch: {
      ...defaults.webSearch,
      ...(stored.webSearch || {}),
    },
    googleDrive: {
      ...defaults.googleDrive,
      ...(stored.googleDrive || {}),
    },
    unsyncedChanges:
      typeof stored.unsyncedChanges === 'number' ? stored.unsyncedChanges : 0,
  };
}

export async function saveSettings(
  next: ExtensionSettings
): Promise<ExtensionSettings> {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  }
  return next;
}

export async function patchSettings(
  patch: Partial<ExtensionSettings>
): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const next: ExtensionSettings = {
    ...current,
    ...patch,
    webSearch: patch.webSearch
      ? { ...current.webSearch, ...patch.webSearch }
      : current.webSearch,
    googleDrive: patch.googleDrive
      ? { ...current.googleDrive, ...patch.googleDrive }
      : current.googleDrive,
  };
  return saveSettings(next);
}

export async function incrementUnsynced(delta = 1): Promise<number> {
  const current = await loadSettings();
  const nextCount = Math.max(0, current.unsyncedChanges + delta);
  await saveSettings({ ...current, unsyncedChanges: nextCount });
  return nextCount;
}

export async function resetUnsynced(): Promise<void> {
  await patchSettings({ unsyncedChanges: 0 });
}

export async function queuePendingAction(action: PendingStudyAction): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    await chrome.storage.session.set({ [PENDING_ACTION_KEY]: action });
  } else if (hasChromeStorage()) {
    await chrome.storage.local.set({ [PENDING_ACTION_KEY]: action });
  }
}

export async function clearPendingAction(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.session) {
    await chrome.storage.session.remove(PENDING_ACTION_KEY);
  }
  if (hasChromeStorage()) {
    await chrome.storage.local.remove(PENDING_ACTION_KEY);
  }
}

export async function consumePendingAction(): Promise<PendingStudyAction | null> {
  const storage =
    typeof chrome !== 'undefined' && chrome.storage?.session
      ? chrome.storage.session
      : hasChromeStorage()
        ? chrome.storage.local
        : null;
  if (!storage) return null;
  const raw = await storage.get(PENDING_ACTION_KEY);
  const action = (raw[PENDING_ACTION_KEY] as PendingStudyAction | undefined) || null;
  if (action) {
    await storage.remove(PENDING_ACTION_KEY);
  }
  return action;
}

export function onSettingsChanged(
  callback: (next: ExtensionSettings) => void
): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string
  ) => {
    if (areaName === 'local' && changes[SETTINGS_KEY]) {
      void loadSettings().then(callback);
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

export function makeId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}
