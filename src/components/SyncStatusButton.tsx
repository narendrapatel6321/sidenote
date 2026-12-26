import { useState } from 'react';
import { Cloud, CheckCircle2, Loader2, AlertCircle } from 'lucide-react';
import type { ExtensionSettings } from '../lib/types';
import { patchSettings, resetUnsynced } from '../lib/settings';
import { syncWithGoogleDrive } from '../lib/googleDrive';

interface SyncStatusButtonProps {
  settings: ExtensionSettings;
  compact?: boolean;
  onOpenSettings?: () => void;
  onSynced?: (message: string) => void;
}

export function SyncStatusButton({
  settings,
  compact = false,
  onOpenSettings,
  onSynced,
}: SyncStatusButtonProps) {
  const [syncing, setSyncing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const hasClientId = Boolean(settings.googleDrive.clientId.trim());
  const dirty = settings.unsyncedChanges;

  const handleSync = async () => {
    setErr(null);
    if (!hasClientId) {
      onOpenSettings?.();
      return;
    }
    setSyncing(true);
    try {
      const { result, updatedDrive } = await syncWithGoogleDrive(
        settings.googleDrive,
        true
      );
      await patchSettings({ googleDrive: updatedDrive });
      await resetUnsynced();
      onSynced?.(
        `Synced ${result.mergedCounts.savedItems} notes & ${result.mergedCounts.ideas} ideas`
      );
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="relative flex flex-col items-end shrink-0">
      <button
        type="button"
        onClick={handleSync}
        disabled={syncing}
        aria-label={
          hasClientId
            ? `End Session & Sync to Google Drive (${dirty} unsynced)`
            : 'Configure Google Drive Sync in Settings'
        }
        title={
          hasClientId
            ? `Sync your saved notes and ideas with Google Drive (${dirty} unsynced)`
            : 'Set up optional Google Drive backup in Settings'
        }
        className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border text-xs font-medium transition-colors duration-150 ${
          compact ? 'px-2 py-1.5' : 'px-2.5 py-1.5'
        } ${
          dirty > 0
            ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
            : 'bg-white border-stone-200 text-slate-700 hover:bg-stone-50 hover:border-stone-300'
        }`}
      >
        {syncing ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
        ) : dirty > 0 ? (
          <Cloud className="w-3.5 h-3.5 text-amber-700" />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5 text-accent" />
        )}
        {!compact && (
          <span>
            {syncing
              ? 'Syncing…'
              : hasClientId
                ? dirty > 0
                  ? `Sync now (${dirty})`
                  : 'Synced'
                : dirty > 0
                  ? `Backup (${dirty})`
                  : 'Backup'}
          </span>
        )}
        {compact && dirty > 0 && (
          <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-amber-600 text-white text-[10px] font-semibold">
            {dirty}
          </span>
        )}
      </button>
      {err && (
        <div className="absolute right-0 top-full mt-1 z-40 w-60 rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-800 shadow-lg flex gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="break-words">{err}</p>
            <button
              type="button"
              onClick={() => setErr(null)}
              className="mt-1 underline text-[10px]"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
