import type { GoogleDriveSettings, SyncBundle } from './types';
import { exportSyncBundle, importAndMergeSyncBundle } from './db';
import { exportStudyMarkdown } from './exportMarkdown';
import { isActiveRecord } from './syncMerge';

const DRIVE_SYNC_FILENAME = 'study-companion-sync.json';
const DRIVE_MD_FILENAME = 'study-companion-notes.md';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export function getExtensionRedirectUri(): string {
  if (typeof chrome !== 'undefined' && chrome.identity?.getRedirectURL) {
    return chrome.identity.getRedirectURL();
  }
  return 'https://<EXTENSION_ID>.chromiumapp.org/';
}

export function isDriveTokenValid(drive: GoogleDriveSettings): boolean {
  return Boolean(
    drive.accessToken &&
      drive.tokenExpiresAt &&
      drive.tokenExpiresAt > Date.now() + 60_000
  );
}

/**
 * Brave-compatible Google OAuth2 via chrome.identity.launchWebAuthFlow.
 * (Avoids chrome.identity.getAuthToken, which fails in Brave.)
 */
export async function authorizeGoogleDrive(clientId: string): Promise<{
  accessToken: string;
  tokenExpiresAt: number;
}> {
  if (!clientId.trim()) {
    throw new Error('Paste your Google Cloud OAuth Client ID first.');
  }
  if (typeof chrome === 'undefined' || !chrome.identity?.launchWebAuthFlow) {
    throw new Error('chrome.identity.launchWebAuthFlow is unavailable in this context.');
  }

  const redirectUri = getExtensionRedirectUri();
  const authUrl =
    'https://accounts.google.com/o/oauth2/v2/auth' +
    `?client_id=${encodeURIComponent(clientId.trim())}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    '&response_type=token' +
    `&scope=${encodeURIComponent(DRIVE_SCOPE)}` +
    '&prompt=consent';

  const responseUrl = await chrome.identity.launchWebAuthFlow({
    url: authUrl,
    interactive: true,
  });

  if (!responseUrl) {
    throw new Error('Google sign-in was cancelled.');
  }

  const fragment = new URL(responseUrl).hash.replace(/^#/, '');
  const params = new URLSearchParams(fragment);
  const accessToken = params.get('access_token');
  const expiresIn = Number(params.get('expires_in') || 3600);

  if (!accessToken) {
    const err = params.get('error') || 'Missing access_token in OAuth redirect.';
    throw new Error(`Google Drive auth failed: ${err}`);
  }

  return {
    accessToken,
    tokenExpiresAt: Date.now() + expiresIn * 1000,
  };
}

async function findDriveFileByName(
  token: string,
  name: string
): Promise<string | null> {
  const q = encodeURIComponent(`name = '${name}' and trashed = false`);
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&pageSize=5`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    throw new Error(`Drive search failed (${res.status}): ${(await res.text()).slice(0, 160)}`);
  }
  const data = (await res.json()) as { files?: { id: string }[] };
  return data.files?.[0]?.id ?? null;
}

async function downloadDriveJson(
  token: string,
  fileId: string
): Promise<SyncBundle | null> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) return null;
  try {
    const parsed = (await res.json()) as SyncBundle;
    return parsed?.schemaVersion === 1 ? parsed : null;
  } catch {
    return null;
  }
}

async function uploadMultipartFile(
  token: string,
  name: string,
  content: string,
  mimeType: string,
  existingFileId?: string | null
): Promise<string> {
  const boundary = '----StudyCompanionBoundary' + Math.random().toString(36).slice(2);
  const metadata = existingFileId ? { name } : { name, mimeType };

  const body =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n` +
    `${content}\r\n` +
    `--${boundary}--`;

  const url = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

  const res = await fetch(url, {
    method: existingFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (!res.ok) {
    throw new Error(`Drive upload failed (${res.status}): ${(await res.text()).slice(0, 180)}`);
  }

  const data = (await res.json()) as { id: string };
  return data.id;
}

export interface DriveSyncResult {
  fileId: string;
  syncedAt: number;
  mergedCounts: {
    sources: number;
    savedItems: number;
    quizQuestions: number;
    ideas: number;
  };
}

export async function syncWithGoogleDrive(
  drive: GoogleDriveSettings,
  interactive = true
): Promise<{ result: DriveSyncResult; updatedDrive: GoogleDriveSettings }> {
  let token = drive.accessToken;
  let expiresAt = drive.tokenExpiresAt;

  if (!isDriveTokenValid(drive)) {
    if (!interactive) {
      throw new Error('Google Drive token expired; click End Session & Sync to reconnect.');
    }
    const auth = await authorizeGoogleDrive(drive.clientId);
    token = auth.accessToken;
    expiresAt = auth.tokenExpiresAt;
  }

  const accessToken = token!;
  const existingId =
    drive.lastFileId || (await findDriveFileByName(accessToken, DRIVE_SYNC_FILENAME));

  let merged: SyncBundle;
  if (existingId) {
    const remote = await downloadDriveJson(accessToken, existingId);
    merged = remote
      ? await importAndMergeSyncBundle(remote)
      : await exportSyncBundle();
  } else {
    merged = await exportSyncBundle();
  }

  const jsonFileId = await uploadMultipartFile(
    accessToken,
    DRIVE_SYNC_FILENAME,
    JSON.stringify(merged),
    'application/json',
    existingId
  );

  if (drive.exportMarkdownMirror) {
    const md = exportStudyMarkdown({
      title: 'Sidenote Notes',
      sources: merged.sources.filter(isActiveRecord),
      items: merged.savedItems.filter(isActiveRecord),
      questions: merged.quizQuestions.filter(isActiveRecord),
      memories: merged.docMemories.filter(isActiveRecord),
      ideas: merged.ideas.filter(isActiveRecord),
    });
    const mdFileId = await findDriveFileByName(accessToken, DRIVE_MD_FILENAME);
    await uploadMultipartFile(accessToken, DRIVE_MD_FILENAME, md, 'text/markdown', mdFileId);
  }

  const syncedAt = Date.now();
  return {
    result: {
      fileId: jsonFileId,
      syncedAt,
      mergedCounts: {
        sources: merged.sources.filter(isActiveRecord).length,
        savedItems: merged.savedItems.filter(isActiveRecord).length,
        quizQuestions: merged.quizQuestions.filter(isActiveRecord).length,
        ideas: merged.ideas.filter(isActiveRecord).length,
      },
    },
    updatedDrive: {
      ...drive,
      accessToken,
      tokenExpiresAt: expiresAt,
      lastFileId: jsonFileId,
      lastSyncAt: syncedAt,
    },
  };
}
