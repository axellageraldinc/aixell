import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError } from './http.js';

const execFileAsync = promisify(execFile);

// Renders a self-contained HTML artifact to a PDF buffer using a local headless Chromium binary.
// All network access is blocked via a dead proxy so untrusted/generated HTML cannot make outbound calls.
// If no Chromium binary is installed on the host, throws 501 (pdf_unavailable) so the client falls back
// cleanly to the browser's print dialog.

let cachedBrowser = undefined;
let customRenderer = null;

export const setPdfRendererForTests = (fn) => { customRenderer = fn; };

function isExecutable(file) {
  if (!file) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function findChromiumBinary() {
  if (cachedBrowser !== undefined) return cachedBrowser;

  const candidates = [];
  if (process.env.AIXELL_CHROME_PATH) candidates.push(process.env.AIXELL_CHROME_PATH);

  // Standard PATH locations
  const pathDirs = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const name of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']) {
    for (const dir of pathDirs) candidates.push(path.join(dir, name));
  }

  // Playwright-managed Chromium cache (newest revision first)
  const pwCache = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    const entries = fs.readdirSync(pwCache).filter((name) => name.startsWith('chromium-')).sort().reverse();
    for (const entry of entries) {
      candidates.push(path.join(pwCache, entry, 'chrome-linux64', 'chrome'));
      candidates.push(path.join(pwCache, entry, 'chrome-linux', 'chrome'));
    }
  } catch { /* no playwright cache */ }

  cachedBrowser = candidates.find(isExecutable) ?? null;
  return cachedBrowser;
}

export function pdfFilename(title) {
  const slug = String(title ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'artifact';
  return `${slug}.pdf`;
}

export async function renderArtifactPdf(html) {
  if (customRenderer) return customRenderer(html);
  const browser = findChromiumBinary();
  if (!browser) {
    throw new HttpError(501, 'Server-side PDF export is not available on this host.', 'pdf_unavailable');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aixell-pdf-'));
  const htmlPath = path.join(tmpDir, 'artifact.html');
  const pdfPath = path.join(tmpDir, 'artifact.pdf');
  const profileDir = path.join(tmpDir, 'profile');
  fs.mkdirSync(profileDir, { mode: 0o700 });
  try {
    fs.writeFileSync(htmlPath, String(html ?? ''), { mode: 0o600 });
    const args = [
      '--headless=new',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-crash-reporter',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--disable-background-networking',
      '--proxy-server=http://127.0.0.1:1',
      '--no-pdf-header-footer',
      '--virtual-time-budget=2500',
      `--print-to-pdf=${pdfPath}`,
      `file://${htmlPath}`,
    ];
    await execFileAsync(browser, args, {
      timeout: 25_000,
      maxBuffer: 2 * 1024 * 1024,
      env: { ...process.env, HOME: profileDir, XDG_CONFIG_HOME: profileDir, XDG_CACHE_HOME: profileDir },
    });
    const pdf = fs.readFileSync(pdfPath);
    if (!pdf.length) throw new Error('empty PDF output');
    return pdf;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.warn(`[artifacts] pdf render failed: ${err.message}`);
    throw new HttpError(502, 'Could not render the PDF right now.', 'pdf_failed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
