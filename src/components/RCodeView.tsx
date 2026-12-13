import React, { useEffect, useState } from 'react';
import { Copy, Check, Download } from 'lucide-react';

export const RCodeView: React.FC = () => {
  const [appR, setAppR] = useState('');
  const [installR, setInstallR] = useState('');
  const [activeFile, setActiveFile] = useState<'app.R' | 'install_packages.R'>('app.R');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/api/r-script')
      .then((r) => r.json())
      .then((data: { appR: string; installR: string }) => {
        setAppR(data.appR);
        setInstallR(data.installR);
      })
      .catch(() => {});
  }, []);

  const currentCode = activeFile === 'app.R' ? appR : installR;

  const handleCopy = async () => {
    if (!currentCode) return;
    await navigator.clipboard.writeText(currentCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Código fuente en R (Shiny)</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Implementación completa y autónoma en R con shiny, bslib, httr2, xml2, cachem, DT y openxlsx.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200">
            <button
              type="button"
              onClick={() => setActiveFile('app.R')}
              className={`px-3 py-1 text-xs font-mono font-medium rounded whitespace-nowrap ${
                activeFile === 'app.R'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              app.R
            </button>
            <button
              type="button"
              onClick={() => setActiveFile('install_packages.R')}
              className={`px-3 py-1 text-xs font-mono font-medium rounded whitespace-nowrap ${
                activeFile === 'install_packages.R'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              install_packages.R
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copiado' : 'Copiar código'}
          </button>

          <button
            type="button"
            onClick={() => handleDownload(activeFile, currentCode)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#007A33] hover:bg-[#006128] rounded-md whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Descargar {activeFile}
          </button>
        </div>
      </div>

      <div className="p-4 bg-slate-950 text-slate-100 overflow-x-auto max-h-[68vh]">
        <pre className="font-mono text-xs leading-relaxed">
          <code>{currentCode || 'Cargando script R...'}</code>
        </pre>
      </div>
    </div>
  );
};
