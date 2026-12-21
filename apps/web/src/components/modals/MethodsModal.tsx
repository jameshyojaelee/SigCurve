import { useMemo, useState, type CSSProperties } from 'react';
import {
  generateMethodsParagraph,
  generateWorkspaceMethodsSection,
  SIGCURVE_ENGINE_VERSION,
} from '@sigcurve/stat-core';
import { slugFilename, triggerFileDownload } from '../../store/importers';
import { useStudio } from '../../store/workspaceStore';
import { copyToClipboard, Icon, Modal } from '../UI';

type MethodsFormat = 'prose' | 'latex' | 'markdown';

interface CitationEntry {
  key: string;
  match: RegExp;
  markdown: string;
  bibtex: string;
}

const METHOD_CITATIONS: readonly CitationEntry[] = [
  {
    key: 'motulsky2006rout',
    match: /\bROUT\b/i,
    markdown:
      'Motulsky, H. J., & Brown, R. E. (2006). Detecting outliers when fitting data with nonlinear regression – a new method based on robust nonlinear regression and the false discovery rate. *BMC Bioinformatics*, 7, 123.',
    bibtex: `@article{motulsky2006rout,
  author  = {Motulsky, Harvey J. and Brown, Ronald E.},
  title   = {Detecting outliers when fitting data with nonlinear regression -- a new method based on robust nonlinear regression and the false discovery rate},
  journal = {BMC Bioinformatics},
  year    = {2006},
  volume  = {7},
  pages   = {123}
}`,
  },
  {
    key: 'motulsky2004fitting',
    match: /Levenberg-Marquardt|4PL|5PL|four-parameter|five-parameter|Michaelis|nonlinear|IC50|EC50/i,
    markdown:
      'Motulsky, H., & Christopoulos, A. (2004). *Fitting Models to Biological Data Using Linear and Nonlinear Regression: A Practical Guide to Curve Fitting*. Oxford University Press.',
    bibtex: `@book{motulsky2004fitting,
  author    = {Motulsky, Harvey and Christopoulos, Arthur},
  title     = {Fitting Models to Biological Data Using Linear and Nonlinear Regression},
  publisher = {Oxford University Press},
  year      = {2004}
}`,
  },
  {
    key: 'lord2020superplots',
    match: /SuperPlot/i,
    markdown:
      'Lord, S. J., Velle, K. B., Mullins, R. D., & Fritz-Laylin, L. K. (2020). SuperPlots: Communicating reproducibility and variability in cell biology. *Journal of Cell Biology*, 219(6), e202001064.',
    bibtex: `@article{lord2020superplots,
  author  = {Lord, Samuel J. and Velle, Katrina B. and Mullins, R. Dyche and Fritz-Laylin, Lillian K.},
  title   = {SuperPlots: Communicating reproducibility and variability in cell biology},
  journal = {Journal of Cell Biology},
  year    = {2020},
  volume  = {219},
  number  = {6},
  pages   = {e202001064}
}`,
  },
  {
    key: 'weissgerber2015beyond',
    match: /individual observations/i,
    markdown:
      'Weissgerber, T. L., Milic, N. M., Winham, S. J., & Garovic, V. D. (2015). Beyond bar and line graphs: Time for a new data presentation paradigm. *PLOS Biology*, 13(4), e1002128.',
    bibtex: `@article{weissgerber2015beyond,
  author  = {Weissgerber, Tracey L. and Milic, Natasa M. and Winham, Stacey J. and Garovic, Vesna D.},
  title   = {Beyond bar and line graphs: Time for a new data presentation paradigm},
  journal = {PLOS Biology},
  year    = {2015},
  volume  = {13},
  number  = {4},
  pages   = {e1002128}
}`,
  },
  {
    key: 'welch1947',
    match: /\bWelch\b/i,
    markdown:
      'Welch, B. L. (1947). The generalization of "Student\'s" problem when several different population variances are involved. *Biometrika*, 34(1–2), 28–35.',
    bibtex: `@article{welch1947,
  author  = {Welch, B. L.},
  title   = {The generalization of Student's problem when several different population variances are involved},
  journal = {Biometrika},
  year    = {1947},
  volume  = {34},
  pages   = {28--35}
}`,
  },
  {
    key: 'benjamini1995fdr',
    match: /Benjamini-Hochberg|false discovery rate|\bFDR\b/i,
    markdown:
      'Benjamini, Y., & Hochberg, Y. (1995). Controlling the false discovery rate: A practical and powerful approach to multiple testing. *Journal of the Royal Statistical Society: Series B*, 57(1), 289–300.',
    bibtex: `@article{benjamini1995fdr,
  author  = {Benjamini, Yoav and Hochberg, Yosef},
  title   = {Controlling the false discovery rate: A practical and powerful approach to multiple testing},
  journal = {Journal of the Royal Statistical Society: Series B},
  year    = {1995},
  volume  = {57},
  pages   = {289--300}
}`,
  },
  {
    key: 'kaplan1958',
    match: /Kaplan-Meier|product-limit|log-rank/i,
    markdown:
      'Kaplan, E. L., & Meier, P. (1958). Nonparametric estimation from incomplete observations. *Journal of the American Statistical Association*, 53(282), 457–481.',
    bibtex: `@article{kaplan1958,
  author  = {Kaplan, E. L. and Meier, Paul},
  title   = {Nonparametric estimation from incomplete observations},
  journal = {Journal of the American Statistical Association},
  year    = {1958},
  volume  = {53},
  pages   = {457--481}
}`,
  },
  {
    key: 'pinheiro2000reml',
    match: /\bREML\b|mixed-effects|nested/i,
    markdown:
      'Pinheiro, J. C., & Bates, D. M. (2000). *Mixed-Effects Models in S and S-PLUS*. Springer.',
    bibtex: `@book{pinheiro2000reml,
  author    = {Pinheiro, Jos{\\'e} C. and Bates, Douglas M.},
  title     = {Mixed-Effects Models in S and S-PLUS},
  publisher = {Springer},
  year      = {2000}
}`,
  },
  {
    key: 'tukey1949',
    match: /\bTukey\b/i,
    markdown:
      'Tukey, J. W. (1949). Comparing individual means in the analysis of variance. *Biometrics*, 5(2), 99–114.',
    bibtex: `@article{tukey1949,
  author  = {Tukey, John W.},
  title   = {Comparing individual means in the analysis of variance},
  journal = {Biometrics},
  year    = {1949},
  volume  = {5},
  pages   = {99--114}
}`,
  },
  {
    key: 'dunnett1955',
    match: /\bDunnett\b/i,
    markdown:
      'Dunnett, C. W. (1955). A multiple comparison procedure for comparing several treatments with a control. *Journal of the American Statistical Association*, 50(272), 1096–1121.',
    bibtex: `@article{dunnett1955,
  author  = {Dunnett, Charles W.},
  title   = {A multiple comparison procedure for comparing several treatments with a control},
  journal = {Journal of the American Statistical Association},
  year    = {1955},
  volume  = {50},
  pages   = {1096--1121}
}`,
  },
  {
    key: 'shapiro1965',
    match: /Shapiro-Wilk/i,
    markdown:
      'Shapiro, S. S., & Wilk, M. B. (1965). An analysis of variance test for normality (complete samples). *Biometrika*, 52(3–4), 591–611.',
    bibtex: `@article{shapiro1965,
  author  = {Shapiro, S. S. and Wilk, M. B.},
  title   = {An analysis of variance test for normality (complete samples)},
  journal = {Biometrika},
  year    = {1965},
  volume  = {52},
  pages   = {591--611}
}`,
  },
  {
    key: 'delong1988roc',
    match: /\bROC\b|DeLong|receiver operating/i,
    markdown:
      'DeLong, E. R., DeLong, D. M., & Clarke-Pearson, D. L. (1988). Comparing the areas under two or more correlated receiver operating characteristic curves: A nonparametric approach. *Biometrics*, 44(3), 837–845.',
    bibtex: `@article{delong1988roc,
  author  = {DeLong, Elizabeth R. and DeLong, David M. and Clarke-Pearson, Daniel L.},
  title   = {Comparing the areas under two or more correlated receiver operating characteristic curves: A nonparametric approach},
  journal = {Biometrics},
  year    = {1988},
  volume  = {44},
  pages   = {837--845}
}`,
  },
  {
    key: 'passing1983',
    match: /Passing-Bablok/i,
    markdown:
      'Passing, H., & Bablok, W. (1983). A new biometrical procedure for testing the equality of measurements from two different analytical methods. *Journal of Clinical Chemistry and Clinical Biochemistry*, 21(11), 709–720.',
    bibtex: `@article{passing1983,
  author  = {Passing, H. and Bablok, W.},
  title   = {A new biometrical procedure for testing the equality of measurements from two different analytical methods},
  journal = {Journal of Clinical Chemistry and Clinical Biochemistry},
  year    = {1983},
  volume  = {21},
  pages   = {709--720}
}`,
  },
  {
    key: 'baptista1977',
    match: /Baptista-Pike|Fisher/i,
    markdown:
      'Baptista, J., & Pike, M. C. (1977). Algorithm AS 115: Exact two-sided confidence limits for the odds ratio in a 2×2 table. *Applied Statistics*, 26(2), 214–220.',
    bibtex: `@article{baptista1977,
  author  = {Baptista, J. and Pike, M. C.},
  title   = {Exact two-sided confidence limits for the odds ratio in a 2x2 table},
  journal = {Applied Statistics},
  year    = {1977},
  volume  = {26},
  pages   = {214--220}
}`,
  },
];

const SIGCURVE_CITATION: CitationEntry = {
  key: 'sigcurve',
  match: /.*/,
  markdown: `SigCurve Scientific Biostatistics & Publication Graphing Studio (v${SIGCURVE_ENGINE_VERSION}). Reproducible local-first statistical analysis and vector figure engine.`,
  bibtex: `@software{sigcurve,
  title   = {SigCurve: Scientific Biostatistics and Publication Graphing Studio},
  version = {${SIGCURVE_ENGINE_VERSION}},
  year    = {2026},
  note    = {Local-first reproducible biostatistics and vector figure engine}
}`,
};

function escapeLatexProse(text: string): string {
  return text
    .replaceAll('\\', '\\textbackslash{}')
    .replaceAll('%', '\\%')
    .replaceAll('&', '\\&')
    .replaceAll('#', '\\#')
    .replaceAll('_', '\\_')
    .replaceAll('±', '$\\pm$')
    .replaceAll('α', '$\\alpha$')
    .replaceAll('χ²', '$\\chi^2$')
    .replaceAll('R²', '$R^2$')
    .replaceAll('≤', '$\\le$')
    .replaceAll('≥', '$\\ge$')
    .replaceAll('×', '$\\times$')
    .replaceAll('–', '--')
    .replaceAll('—', '---')
    .replaceAll('−', '$-$');
}

function collectMatchedCitations(prose: string): CitationEntry[] {
  const matched = METHOD_CITATIONS.filter((entry) => entry.match.test(prose));
  return [SIGCURVE_CITATION, ...matched];
}

function formatAsLatex(prose: string, citations: readonly CitationEntry[]): string {
  const citeKeys = citations.map((c) => c.key).join(',');
  const escaped = escapeLatexProse(prose.trim());
  const paragraphs = escaped.split(/\n{2,}/);
  if (paragraphs.length > 0) {
    const lastIdx = paragraphs.length - 1;
    const last = paragraphs[lastIdx];
    paragraphs[lastIdx] = last.endsWith('.')
      ? `${last.slice(0, -1)}~\\cite{${citeKeys}}.`
      : `${last}~\\cite{${citeKeys}}`;
  }
  const bibtexBlock = citations.map((c) => c.bibtex).join('\n\n');
  return [
    '\\subsection*{Statistical Analysis}',
    paragraphs.join('\n\n'),
    '',
    '% ---------------------------------------------------------------------------',
    '% BibTeX References (copy into your Overleaf references.bib file)',
    '% ---------------------------------------------------------------------------',
    bibtexBlock,
  ].join('\n');
}

function formatAsMarkdown(prose: string, citations: readonly CitationEntry[]): string {
  const citeNums = citations.map((_, i) => i + 1).join(', ');
  const paragraphs = prose.trim().split(/\n{2,}/);
  if (paragraphs.length > 0) {
    const lastIdx = paragraphs.length - 1;
    const last = paragraphs[lastIdx];
    paragraphs[lastIdx] = last.endsWith('.')
      ? `${last.slice(0, -1)} [${citeNums}].`
      : `${last} [${citeNums}]`;
  }
  const refList = citations.map((c, idx) => `${idx + 1}. ${c.markdown}`).join('\n');
  return ['## Statistical Analysis', '', paragraphs.join('\n\n'), '', '### References', '', refList].join('\n');
}

export function MethodsModal({ close }: { close: () => void }) {
  const s = useStudio();
  const [selectedId, setSelectedId] = useState<string>('all');
  const [includeAssumptions, setIncludeAssumptions] = useState(true);
  const [format, setFormat] = useState<MethodsFormat>('prose');
  const [copied, setCopied] = useState(false);

  const prose = useMemo(() => {
    if (selectedId === 'all') {
      return generateWorkspaceMethodsSection(
        s.workspace,
        s.snapshot.results,
        s.resolvedTables,
        { includeExclusions: includeAssumptions, includeDataPresentation: true },
      ).fullText;
    }
    const node = s.workspace.analyses.find((a) => a.id === selectedId);
    const res = node ? s.snapshot.results[node.id] : undefined;
    if (!node || !res) return 'Selected analysis has no computed result yet.';
    const tbl = s.resolvedTables[node.sourceId] ?? s.workspace.tables.find((t) => t.id === node.sourceId);
    return generateMethodsParagraph(node, res, {
      table: tbl,
      options: { includeExclusions: includeAssumptions, includeDataPresentation: true },
    });
  }, [selectedId, includeAssumptions, s.workspace, s.snapshot.results, s.resolvedTables]);

  const citations = useMemo(() => collectMatchedCitations(prose), [prose]);

  const outputText = useMemo(() => {
    if (format === 'latex') return formatAsLatex(prose, citations);
    if (format === 'markdown') return formatAsMarkdown(prose, citations);
    return prose;
  }, [format, prose, citations]);

  const wordCount = useMemo(
    () => prose.trim().split(/\s+/).filter(Boolean).length,
    [prose],
  );

  const downloadExt = format === 'latex' ? 'tex' : 'md';
  const copyLabel =
    format === 'latex'
      ? 'Copy LaTeX'
      : format === 'markdown'
        ? 'Copy Markdown'
        : 'Copy Paragraph';

  const handleCopy = async () => {
    await copyToClipboard(outputText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
    s.notify(
      format === 'latex'
        ? 'Copied LaTeX methods & BibTeX citations'
        : format === 'markdown'
          ? 'Copied Markdown methods & references'
          : 'Copied Methods paragraph to clipboard',
    );
  };

  return (
    <Modal
      id="methods-modal"
      title="Statistical Methods"
      close={close}
      footer={
        <>
          <button
            type="button"
            className="sc-btn"
            data-testid="methods-download-btn"
            title={
              format === 'latex'
                ? 'Download LaTeX methods and BibTeX file for Overleaf'
                : 'Download statistical methods section as a Markdown file'
            }
            onClick={() => {
              triggerFileDownload(
                slugFilename(`${s.workspace.name}-methods`, downloadExt),
                outputText,
                format === 'latex' ? 'application/x-tex;charset=utf-8' : 'text/markdown;charset=utf-8',
              );
              s.notify(`Downloaded Methods (.${downloadExt})`);
            }}
          >
            <Icon name="download" size={13} />
            <span>Download .{downloadExt}</span>
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            data-testid="methods-copy-btn"
            title={
              format === 'latex'
                ? 'Copy Overleaf-ready LaTeX methods and BibTeX citations'
                : format === 'markdown'
                  ? 'Copy Markdown methods and numbered references to clipboard'
                  : 'Copy manuscript-ready Methods paragraph for Word or Google Docs'
            }
            onClick={() => void handleCopy()}
          >
            <Icon name={copied ? 'check' : 'copy'} size={13} />
            <span>{copied ? 'Copied ✓' : copyLabel}</span>
          </button>
        </>
      }
    >
      <div className="sc-spread" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div
          className="sc-subtabs"
          role="tablist"
          aria-label="Methods output format"
          data-active-index={format === 'prose' ? 0 : format === 'latex' ? 1 : 2}
          style={
            {
              '--seg-index': format === 'prose' ? 0 : format === 'latex' ? 1 : 2,
              '--seg-count': 3,
            } as CSSProperties
          }
        >
          <button
            type="button"
            role="tab"
            aria-selected={format === 'prose'}
            className={`sc-subtab ${format === 'prose' ? 'active' : ''}`}
            data-testid="methods-format-prose"
            title="Plain manuscript prose ready for Word or Google Docs"
            onClick={() => {
              setFormat('prose');
              setCopied(false);
            }}
          >
            Journal Prose
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={format === 'latex'}
            className={`sc-subtab ${format === 'latex' ? 'active' : ''}`}
            data-testid="methods-format-latex"
            title="Overleaf-ready LaTeX section with matched BibTeX references"
            onClick={() => {
              setFormat('latex');
              setCopied(false);
            }}
          >
            LaTeX + BibTeX
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={format === 'markdown'}
            className={`sc-subtab ${format === 'markdown' ? 'active' : ''}`}
            data-testid="methods-format-markdown"
            title="Markdown section with numbered scientific literature citations"
            onClick={() => {
              setFormat('markdown');
              setCopied(false);
            }}
          >
            Markdown Citations
          </button>
        </div>

        <span className="sc-badge sc-badge-fit sc-badge-pill">
          {format === 'prose'
            ? `Manuscript-ready · ${wordCount} words`
            : `${format === 'latex' ? 'Overleaf' : 'Markdown'} · ${citations.length} refs`}
        </span>
      </div>

      <div className="sc-row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <select
          className="sc-select"
          aria-label="Analysis scope"
          title="Choose whether to export full workspace methods or one analysis"
          value={selectedId}
          onChange={(e) => {
            setSelectedId(e.target.value);
            setCopied(false);
          }}
        >
          <option value="all">Full Workspace Methods</option>
          {s.workspace.analyses.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>

        <label
          className="sc-row"
          title="Include assumption checks and non-destructive outlier exclusion counts"
          style={{ gap: 6, fontSize: 12, color: 'var(--text)', cursor: 'pointer' }}
        >
          <input
            type="checkbox"
            checked={includeAssumptions}
            onChange={(e) => setIncludeAssumptions(e.target.checked)}
          />
          <span>Include assumptions &amp; exclusions</span>
        </label>
      </div>

      <textarea
        className="sc-textarea"
        data-testid="methods-prose-text"
        rows={12}
        readOnly
        value={outputText}
        style={{
          padding: 14,
          borderRadius: 7,
          fontSize: format === 'prose' ? 13 : 12,
          lineHeight: format === 'prose' ? '21px' : '19px',
          fontFamily: format === 'prose' ? 'var(--font-sans)' : 'var(--font-mono)',
          background: 'var(--panel)',
        }}
      />
    </Modal>
  );
}
