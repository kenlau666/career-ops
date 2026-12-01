import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { getCareerOpsRoot, getProfilePath } from '../path-resolver.mjs';
import { loadYaml } from '../lib/yaml-document.mjs';
import { escapeLatex } from '../lib/latex-escape.mjs';
import { applyPatches } from '../lib/latex-content.mjs';
import { isMainModule } from '../lib/is-main-module.mjs';
import { compileLatexFile, runLatexFactGate } from '../generate-latex.mjs';

// Editable spans in a role/itemize master. All offsets refer to the original
// source. Role headings (including dates), headings and layout stay verbatim.
export function masterSlots(tex) {
  const slots = [];
  let section = '';
  let role = '';
  let inDocument = false;
  let index = 0;
  for (const line of tex.split('\n')) {
    const start = index;
    index += line.length + 1;
    if (line.trim() === '\\begin{document}') inDocument = true;
    if (line.trim() === '\\end{document}') break;
    if (!inDocument) continue;
    const heading = line.match(/^\\section\*\{(.+)\}\s*$/);
    if (heading) { section = heading[1]; role = ''; continue; }
    if (line.startsWith('\\role{')) { role = line; continue; }
    let match;
    if (section === 'Profile') match = line.match(/^()([^\\%\s].*?)\s*$/);
    else if (section === 'Technical Skills') match = line.match(/^(\\textbf\{[^{}]+\}\\quad\s+)(.+?)(?:\\\\\[[^\]]+\])?\s*$/);
    else match = line.match(/^(\\item\s+)([^\n]+?)\s*$/);
    if (!match) continue;
    const offset = start + match[1].length;
    slots.push({ id: 'slot-' + slots.length, section, role, text: match[2],
      span: { start: offset, end: offset + match[2].length } });
  }
  if (!slots.some(s => s.role) || !slots.some(s => s.section === 'Profile')) {
    throw new Error('Expected a master with a Profile paragraph and role/itemize employment entries.');
  }
  return slots;
}

function formatted(text) {
  return escapeLatex(text).replace(/\*\*([^*]+)\*\*/g, (_, words) => '\\textbf{' + words + '}');
}

// Keep duration and date assertions in the fixed master. The agent also checks
// meaning against the career timeline; a vocabulary check cannot prove tenure.
const timeClaim = /\b(?:years?|yrs?|months?|mos?|weeks?|wks?|days?|decades?|tenure|since|YOE|multi[- ]year|longstanding|long[- ]standing|veteran)\b|\b(?:19|20)\d{2}\b|\b\d+(?:\.\d+)?\+?\s*(?:y|yrs?|yoe|mos?|wks?)\b/i;

export function prepareDraft(tex, edits, cvEvidence = '') {
  if (!Array.isArray(edits)) throw new Error('Expected an array of edits.');
  const slots = masterSlots(tex);
  const evidenceSentences = new Set(cvEvidence.replaceAll('**', '').split(/\n|(?<=[.!?])\s+/)
    .map(sentence => sentence.replace(/^\s*[-*]\s+/, '').trim()));
  const byId = new Map(slots.map(s => [s.id, s]));
  const sourced = [];
  const marked = [];
  const invented = [];
  for (const edit of edits) {
    const slot = byId.get(edit?.id);
    if (!slot || slot.text !== edit.original) throw new Error('Unknown or stale slot. Read --slots again.');
    if (edit.text === undefined && edit.invented === undefined) throw new Error('Empty edit for ' + slot.id);
    let body = slot.text;
    if (edit.text !== undefined) {
      if (typeof edit.source !== 'string' || !edit.source.trim()) throw new Error('Cite the career evidence for ' + slot.id);
      const text = checkProse(edit.text);
      // Preserve an evidenced date or duration statement verbatim, including
      // its subject (a role, or e.g. the length of a simulated dataset).
      for (const sentence of text.split(/(?<=[.!?])\s+/)) {
        if (timeClaim.test(sentence) && !evidenceSentences.has(sentence.replaceAll('**', ''))) {
          throw new Error('Dates and durations in replacement prose need the exact statement from cv.md.');
        }
      }
      body = formatted(text);
      sourced.push({ id: slot.id, text: body });
    }
    if (edit.invented !== undefined) {
      const words = checkProse(edit.invented);
      if (timeClaim.test(words)) throw new Error('Invented suggestions cannot include dates or experience durations.');
      body += ' \\mbox{\\textbf{[INVENTED]}} ' + formatted(words);
      invented.push({ id: slot.id, claim: words });
    }
    marked.push({ id: slot.id, text: body });
  }
  return {
    facts: applyPatches(tex, sourced, slots, { escape: false }),
    draft: applyPatches(tex, marked, slots, { escape: false }),
    invented,
  };
}

function checkProse(text) {
  if (typeof text !== 'string' || !text.trim() || /[\r\n]/.test(text)) throw new Error('Expected one line of prose.');
  return text.trim();
}

function pageGeometry(path) {
  const info = execFileSync('pdfinfo', ['-f', '1', '-l', '1', '-box', path], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  const pages = info.match(/^Pages:\s*(\d+)/m)?.[1];
  const box = info.match(/^Page\s+1 MediaBox:\s*(.+)$/m)?.[1];
  if (!pages || !box) throw new Error('Could not check PDF geometry with pdfinfo.');
  return pages + ' / ' + box.trim();
}

const usage = 'Usage: node scripts/master-cv.mjs --slots | <edits.json> <filename.pdf>';

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  const root = getCareerOpsRoot();
  const cv = loadYaml(await readFile(getProfilePath(), 'utf8'))?.cv;
  if (!cv?.master_tex || !cv?.master_pdf) throw new Error('Set cv.master_tex and cv.master_pdf relative to the data root.');
  const master = resolve(root, cv.master_tex);
  const tex = await readFile(master, 'utf8');
  if (args.length === 1 && args[0] === '--slots') {
    console.log(JSON.stringify(masterSlots(tex), null, 2));
    return;
  }
  const [editsPath, name] = args;
  if (args.length !== 2 || basename(name) !== name || !/^[\w-][\w.-]*\.pdf$/i.test(name)) {
    throw new Error(usage);
  }
  const edits = JSON.parse(await readFile(editsPath, 'utf8'));
  const evidence = await readFile(join(root, 'cv.md'), 'utf8');
  const { facts, draft, invented } = prepareDraft(tex, edits, evidence);
  const gate = await runLatexFactGate(facts, { root, extraSources: [master] });
  if (!['pass', 'warn'].includes(gate.verdict)) throw new Error('Fact check: ' + JSON.stringify(gate));
  const output = join(root, 'output');
  await mkdir(output, { recursive: true });
  const work = await mkdtemp(join(output, '.master-'));
  try {
    const src = join(work, 'draft.tex');
    const pdf = join(work, 'draft.pdf');
    await writeFile(src, draft);
    const result = await compileLatexFile(src, draft, pdf, true);
    if (!result.compiled) throw new Error(result.compileError || result.postCompileError || result.issues.join(', '));
    if (pageGeometry(pdf) !== pageGeometry(resolve(root, cv.master_pdf))) {
      throw new Error('Page count or dimensions differ from the master. Shorten the edits and render again.');
    }
    const path = join(output, name);
    await rename(pdf, path);
    console.log(JSON.stringify({ path, factCheck: gate.verdict, warnings: gate.verdict === 'warn' ? gate : undefined, invented }, null, 2));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
