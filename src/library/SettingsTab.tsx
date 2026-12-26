import { useEffect, useState } from 'react';
import {
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Copy,
  Cloud,
  Database,
  Monitor,
  Sun,
  Moon,
} from 'lucide-react';
import {
  LLM_PRESETS,
  makeId,
  resetUnsynced,
  saveSettings,
} from '../lib/settings';
import { testConnection } from '../lib/llm';
import { clearPdfDocs, getStorageStats } from '../lib/db';
import { getExtensionRedirectUri, syncWithGoogleDrive } from '../lib/googleDrive';
import type {
  ExtensionSettings,
  LLMProfile,
  ThemeMode,
  WebSearchProvider,
} from '../lib/types';

interface SettingsTabProps {
  settings: ExtensionSettings;
  onUpdateSettings: (next: ExtensionSettings) => void;
  onRefreshData: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function SettingsTab({
  settings,
  onUpdateSettings,
  onRefreshData,
  onToast,
}: SettingsTabProps) {
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [syncing, setSyncing] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [stats, setStats] = useState<Awaited<ReturnType<typeof getStorageStats>> | null>(null);

  const redirectUri = getExtensionRedirectUri();

  useEffect(() => {
    void getStorageStats().then(setStats);
  }, []);

  const persist = async (next: ExtensionSettings) => {
    onUpdateSettings(next);
    await saveSettings(next);
  };

  const updateProfile = (id: string, patch: Partial<LLMProfile>) => {
    const nextProfiles = settings.profiles.map((p) =>
      p.id === id ? { ...p, ...patch } : p
    );
    void persist({ ...settings, profiles: nextProfiles });
  };

  const addPresetProfile = (presetName: string) => {
    const preset = LLM_PRESETS.find((p) => p.name === presetName) || LLM_PRESETS[0];
    const created: LLMProfile = {
      id: makeId('prof'),
      name: preset.name,
      baseUrl: preset.baseUrl,
      apiKey: '',
      model: preset.model,
    };
    void persist({
      ...settings,
      profiles: [...settings.profiles, created],
      activeProfileId: created.id,
    });
    onToast(`Added profile: ${preset.name}`);
  };

  const removeProfile = (id: string) => {
    if (settings.profiles.length <= 1) return;
    const nextProfiles = settings.profiles.filter((p) => p.id !== id);
    const nextActive =
      settings.activeProfileId === id ? nextProfiles[0].id : settings.activeProfileId;
    void persist({ ...settings, profiles: nextProfiles, activeProfileId: nextActive });
  };

  const handleTest = async (profile: LLMProfile) => {
    setTestingId(profile.id);
    const res = await testConnection(profile);
    setTestResult((prev) => ({
      ...prev,
      [profile.id]: { ok: res.ok, msg: res.message },
    }));
    setTestingId(null);
  };

  const handleManualSync = async () => {
    setSyncing(true);
    try {
      const { result, updatedDrive } = await syncWithGoogleDrive(
        settings.googleDrive,
        true
      );
      await persist({
        ...settings,
        googleDrive: updatedDrive,
        unsyncedChanges: 0,
      });
      await resetUnsynced();
      await onRefreshData();
      onToast(
        `Synced ${result.mergedCounts.savedItems} notes, ${result.mergedCounts.quizQuestions} quizzes, ${result.mergedCounts.ideas} ideas`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* LLM Provider Profiles (Manual 1-Click Switch) */}
      <section className="rounded-xl bg-white border border-stone-200 p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-ink">
              AI Provider Setup
            </h2>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Pick a provider, paste your key, and test it. Keys stay privately on your device in{' '}
              <code className="bg-stone-100 text-slate-800 px-1.5 py-0.5 rounded font-mono text-[11px]">chrome.storage.local</code>.
            </p>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {LLM_PRESETS.map((preset) => (
              <button
                key={preset.name}
                type="button"
                onClick={() => addPresetProfile(preset.name)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 bg-zinc-50 hover:bg-accent-muted text-[11px] text-zinc-700"
              >
                <Plus className="w-3 h-3" /> {preset.name.split(' ')[0]}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-3">
          {settings.profiles.map((profile) => {
            const isActive = profile.id === settings.activeProfileId;
            const res = testResult[profile.id];
            return (
              <div
                key={profile.id}
                className={`rounded-xl border p-3.5 space-y-2.5 ${
                  isActive ? 'border-accent bg-accent-muted/30' : 'border-zinc-200 bg-paper'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="active-profile"
                      checked={isActive}
                      onChange={() => void persist({ ...settings, activeProfileId: profile.id })}
                      className="accent-teal-700"
                    />
                    <input
                      value={profile.name}
                      onChange={(e) => updateProfile(profile.id, { name: e.target.value })}
                      className="font-semibold text-xs bg-transparent border-b border-transparent focus:border-accent focus:outline-none"
                    />
                    {isActive && (
                      <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-accent text-white">
                        Active
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={testingId === profile.id}
                      onClick={() => void handleTest(profile)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-zinc-300 bg-white hover:bg-zinc-50 text-[11px] font-medium"
                    >
                      {testingId === profile.id && <Loader2 className="w-3 h-3 animate-spin" />}
                      Test Connection
                    </button>
                    {settings.profiles.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeProfile(profile.id)}
                        className="p-1 rounded hover:bg-rose-50 text-zinc-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  {showAdvanced && (
                    <>
                      <input
                        value={profile.baseUrl}
                        onChange={(e) => updateProfile(profile.id, { baseUrl: e.target.value })}
                        placeholder="Base URL"
                        className="sm:col-span-2 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-ink placeholder:text-stone-500 focus:border-accent focus:outline-none"
                      />
                      <input
                        value={profile.model}
                        onChange={(e) => updateProfile(profile.id, { model: e.target.value })}
                        placeholder="Model ID"
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-ink placeholder:text-stone-500 focus:border-accent focus:outline-none"
                      />
                    </>
                  )}
                  <input
                    type="password"
                    value={profile.apiKey}
                    onChange={(e) => updateProfile(profile.id, { apiKey: e.target.value })}
                    placeholder="API Key (leave blank for local Ollama)"
                    className="sm:col-span-3 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-ink placeholder:text-stone-500 focus:border-accent focus:outline-none"
                  />
                </div>

                {res && (
                  <p
                    className={`flex items-center gap-1.5 text-[11px] ${
                      res.ok ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {res.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    {res.msg}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Appearance / Theme (always visible in Simple mode) */}
      <section className="rounded-xl bg-white border border-stone-200 p-5 space-y-3 shadow-sm">
        <div>
          <h2 className="text-sm font-semibold text-ink">Appearance</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Warm editorial paper in Light mode, crisp minimal charcoal in Dark mode. PDF pages
            stay white so diagrams and equations remain readable.
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-1 gap-1">
          {([
            { mode: 'system', label: 'System', icon: <Monitor className="w-3.5 h-3.5" /> },
            { mode: 'light', label: 'Light', icon: <Sun className="w-3.5 h-3.5" /> },
            { mode: 'dark', label: 'Dark', icon: <Moon className="w-3.5 h-3.5" /> },
          ] as { mode: ThemeMode; label: string; icon: React.ReactNode }[]).map((opt) => (
            <button
              key={opt.mode}
              type="button"
              data-testid={`theme-option-${opt.mode}`}
              onClick={() => void persist({ ...settings, theme: opt.mode })}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                settings.theme === opt.mode
                  ? 'bg-accent text-white shadow-sm'
                  : 'text-slate-700 hover:bg-white'
              }`}
            >
              {opt.icon}
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Toggle for Advanced Power Options */}
      <div className="flex justify-center">
        <button
          type="button"
          data-testid="toggle-advanced-settings"
          onClick={() => setShowAdvanced((v) => !v)}
          className="px-4 py-2 rounded-lg border border-stone-200 bg-white hover:bg-stone-50 text-xs font-medium text-slate-700 transition-colors"
        >
          {showAdvanced
            ? 'Hide advanced settings (URLs, Web Search, Google Drive, Storage)'
            : 'Show advanced settings (URLs, Web Search, Google Drive, Storage)'}
        </button>
      </div>

      {showAdvanced && (
        <>
      {/* Web Search (Pluggable — Exa Default) */}
      <section className="rounded-xl bg-white border border-zinc-200 p-5 space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-ink">
            External Web Search (Final Escalation Step)
          </h2>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            Recommended: <strong>Exa AI</strong> (semantic/neural search with page highlights,
            generous no-card free tier). Also supports Tavily, Brave Search, and Serper.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          <select
            value={settings.webSearch.provider}
            onChange={(e) =>
              void persist({
                ...settings,
                webSearch: {
                  ...settings.webSearch,
                  provider: e.target.value as WebSearchProvider,
                },
              })
            }
            className="rounded-lg border border-zinc-300 bg-white px-2.5 py-2 focus:border-accent focus:outline-none"
          >
            <option value="exa">Exa AI (Recommended)</option>
            <option value="tavily">Tavily</option>
            <option value="brave">Brave Search API</option>
            <option value="serper">Serper</option>
            <option value="none">Disabled</option>
          </select>
          <input
            type="password"
            value={settings.webSearch.apiKey}
            onChange={(e) =>
              void persist({
                ...settings,
                webSearch: { ...settings.webSearch, apiKey: e.target.value },
              })
            }
            placeholder="Search API Key"
            className="sm:col-span-2 rounded-lg border border-zinc-300 bg-white px-2.5 py-2 focus:border-accent focus:outline-none"
          />
        </div>
      </section>

      {/* Behavior Toggles */}
      <section className="rounded-xl bg-white border border-zinc-200 p-5 space-y-3 text-xs">
        <h2 className="text-sm font-semibold text-ink">Study Behavior</h2>
        {[
          {
            key: 'autoQuiz' as const,
            title: 'Auto-generate 1–2 deep quiz questions',
            desc: 'Runs after every Explain / Summarize with inline Keep / Discard toggles.',
          },
          {
            key: 'enableTools' as const,
            title: 'Enable 3-tier backward-first tool loop',
            desc: 'Allows get_previous_context, search_doc, read_section, search_my_notes, and web_search.',
          },
          {
            key: 'popoverEnabled' as const,
            title: 'Show floating highlight popover on webpages',
            desc: 'Shadow DOM toolbar appears when selecting text on blogs/newsletters.',
          },
        ].map((item) => (
          <label
            key={item.key}
            className="flex items-start justify-between gap-4 py-1.5 cursor-pointer"
          >
            <div>
              <p className="font-medium text-ink">{item.title}</p>
              <p className="text-[11.5px] text-slate-600 mt-0.5">{item.desc}</p>
            </div>
            <input
              type="checkbox"
              checked={settings[item.key]}
              onChange={(e) => void persist({ ...settings, [item.key]: e.target.checked })}
              className="mt-1 accent-teal-700 w-4 h-4"
            />
          </label>
        ))}
      </section>

      {/* Google Drive Session-End Sync (Brave-Safe launchWebAuthFlow) */}
      <section className="rounded-xl bg-white border border-zinc-200 p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Cloud className="w-4 h-4 text-accent" />
          <h2 className="text-sm font-semibold text-ink">
            Session-End Google Drive Sync (Brave-Compatible)
          </h2>
        </div>
        <p className="text-xs text-slate-700 leading-relaxed">
          All notes, memories, quizzes, and ideas stay fast &amp; local in IndexedDB during
          reading. Clicking <strong>End Session &amp; Sync</strong> merges changes via{' '}
          <code className="bg-stone-100 text-slate-800 px-1 rounded">launchWebAuthFlow</code> (<code className="bg-stone-100 text-slate-800 px-1 rounded">drive.file</code> scope)
          into <code className="bg-stone-100 text-slate-800 px-1 rounded">study-companion-sync.json</code>.
          Google access tokens expire after ~1 hour without a backend, so background alarms
          only sync silently while your token is still valid.
        </p>

        <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-[11px] text-amber-900 space-y-1">
          <p className="font-semibold">One-time Google Cloud Setup (and unpacked ID warning)</p>
          <ol className="list-decimal ml-4 space-y-0.5">
            <li>Create an OAuth 2.0 Client ID (Web application) in Google Cloud Console with Drive API enabled.</li>
            <li>Add this exact Authorized Redirect URI:</li>
          </ol>
          <div className="flex items-center gap-1.5 mt-1">
            <code className="flex-1 bg-white border border-amber-300 rounded px-2 py-1 text-[11px] truncate">
              {redirectUri}
            </code>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(redirectUri);
                onToast('Copied redirect URI');
              }}
              className="px-2 py-1 rounded border border-amber-300 bg-white hover:bg-amber-100"
            >
              <Copy className="w-3 h-3" />
            </button>
          </div>
          <p className="pt-1">
            <strong>Do not move the unpacked <code>dist/</code> folder</strong> after registering
            this URI (moving it changes Brave&apos;s generated extension ID unless you pin a{' '}
            <code>&quot;key&quot;</code> in <code>manifest.json</code>).
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-2 text-xs">
          <input
            value={settings.googleDrive.clientId}
            onChange={(e) =>
              void persist({
                ...settings,
                googleDrive: { ...settings.googleDrive, clientId: e.target.value },
              })
            }
            placeholder="YOUR_CLIENT_ID.apps.googleusercontent.com"
            className="flex-1 rounded-lg border border-zinc-300 px-2.5 py-2 focus:border-accent focus:outline-none"
          />
          <button
            type="button"
            disabled={syncing || !settings.googleDrive.clientId.trim()}
            onClick={() => void handleManualSync()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white font-medium disabled:opacity-50"
          >
            {syncing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            End Session &amp; Sync ({settings.unsyncedChanges})
          </button>
        </div>

        <label className="flex items-center gap-2 text-xs text-zinc-700 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.googleDrive.exportMarkdownMirror}
            onChange={(e) =>
              void persist({
                ...settings,
                googleDrive: {
                  ...settings.googleDrive,
                  exportMarkdownMirror: e.target.checked,
                },
              })
            }
            className="accent-teal-700"
          />
          Also upload a readable Obsidian Markdown mirror (<code>study-companion-notes.md</code>)
        </label>

        {settings.googleDrive.lastSyncAt && (
          <p className="text-[11.5px] text-slate-600">
            Last synced: {new Date(settings.googleDrive.lastSyncAt).toLocaleString()}
          </p>
        )}
      </section>

      {/* Local Storage Stats */}
      <section className="rounded-xl bg-white border border-zinc-200 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-accent" />
            <h2 className="text-sm font-semibold text-ink">Local IndexedDB Storage</h2>
          </div>
          <button
            type="button"
            onClick={async () => {
              await clearPdfDocs();
              setStats(await getStorageStats());
              onToast('Cleared cached PDF text index');
            }}
            className="px-2.5 py-1 rounded-lg border border-zinc-300 text-xs text-zinc-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200"
          >
            Clear PDF Text Cache
          </button>
        </div>
        {stats && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            {[
              { label: 'Sources', val: stats.sources },
              { label: 'Saved Notes', val: stats.savedItems },
              { label: 'Quiz Questions', val: stats.quizQuestions },
              { label: 'Doc Memories', val: stats.docMemories },
              { label: 'Ideas', val: stats.ideas },
              { label: 'Cached PDF Pages', val: `${stats.pdfPagesTotal} (${stats.pdfDocs} books)` },
            ].map((s) => (
              <div key={s.label} className="rounded-lg bg-zinc-50 border border-zinc-200 p-2.5">
                <p className="text-[11px] text-zinc-500">{s.label}</p>
                <p className="font-semibold text-ink mt-0.5">{s.val}</p>
              </div>
            ))}
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
}
