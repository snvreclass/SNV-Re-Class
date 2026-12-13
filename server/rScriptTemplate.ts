import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const R_SHINY_DIR = path.resolve(__dirname, '../r-shiny');

function loadRScript(filename: string): string {
  try {
    return fs.readFileSync(path.resolve(R_SHINY_DIR, filename), 'utf-8');
  } catch {
    return `# Unable to load ${filename}\n`;
  }
}

export const R_INSTALL_PACKAGES_SCRIPT = loadRScript('install_packages.R');
export const R_SHINY_APP_SCRIPT = loadRScript('app.R');
