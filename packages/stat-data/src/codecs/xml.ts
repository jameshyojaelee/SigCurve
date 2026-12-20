/**
 * Pure-TS XXE-Safe Lightweight XML Parser & Serializer.
 *
 * Zero DOM / Zero Node builtins. Explicitly rejects DOCTYPE/ENTITY declarations
 * to prevent XXE & Billion Laughs entity-expansion attacks when reading untrusted
 * `.pzfx` or `.xlsx` files.
 */

export interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
  /** Ordered mixed-content nodes (text chunks and child elements) preserving document order. */
  nodes?: Array<string | XmlElement>;
}

/** Illegal XML 1.0 control characters (everything below 0x20 except Tab, LF, CR). */
// eslint-disable-next-line no-control-regex
const ILLEGAL_XML_CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

export function stripIllegalXmlChars(value: string): string {
  return value.replace(ILLEGAL_XML_CTRL_RE, '');
}

export function escapeXml(value: string): string {
  return stripIllegalXmlChars(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g,
    (match, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default: {
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
              ? String.fromCodePoint(code)
              : match;
          }
          if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
              ? String.fromCodePoint(code)
              : match;
          }
          return match;
        }
      }
    },
  );
}

const FORBIDDEN_DTD_RE = /<!\s*(DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)\b/i;
const CDATA_SECTION_RE = /<!\[CDATA\[[\s\S]*?\]\]>/g;

/**
 * Verify that an XML string contains no forbidden DTD/ENTITY declarations
 * (XXE & Billion Laughs entity-expansion protection).
 * Properly terminated `<![CDATA[...]]>` text payloads are stripped before checking
 * so literal XML/HTML snippets inside CDATA are allowed while real declarations
 * outside CDATA (or inside unterminated CDATA) remain strictly blocked.
 */
export function assertXmlSafe(xml: string): void {
  const withoutCdata = xml.includes('<![CDATA[') ? xml.replace(CDATA_SECTION_RE, ' ') : xml;
  if (FORBIDDEN_DTD_RE.test(withoutCdata)) {
    throw new Error('XML security error: DOCTYPE and ENTITY declarations are forbidden (XXE protection)');
  }
}

/**
 * Linear-time XML attribute parser (ReDoS-free).
 */
export function parseXmlAttrs(attrSrc: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const lenA = attrSrc.length;
  let i = 0;
  while (i < lenA) {
    while (i < lenA && attrSrc.charCodeAt(i) <= 32) i++;
    if (i >= lenA) break;
    const c0 = attrSrc.charCodeAt(i);
    const isNameStart =
      (c0 >= 65 && c0 <= 90) ||
      (c0 >= 97 && c0 <= 122) ||
      c0 === 95;
    if (!isNameStart) {
      i++;
      continue;
    }
    const startName = i;
    i++;
    while (i < lenA) {
      const cc = attrSrc.charCodeAt(i);
      if (
        (cc >= 65 && cc <= 90) ||
        (cc >= 97 && cc <= 122) ||
        (cc >= 48 && cc <= 57) ||
        cc === 95 || cc === 58 || cc === 46 || cc === 45
      ) {
        i++;
      } else {
        break;
      }
    }
    const name = attrSrc.slice(startName, i);
    while (i < lenA && attrSrc.charCodeAt(i) <= 32) i++;
    if (i >= lenA || attrSrc[i] !== '=') {
      continue;
    }
    i++; // skip '='
    while (i < lenA && attrSrc.charCodeAt(i) <= 32) i++;
    if (i >= lenA) break;
    const quote = attrSrc[i];
    if (quote === '"' || quote === "'") {
      i++;
      const valStart = i;
      const valEnd = attrSrc.indexOf(quote, valStart);
      if (valEnd === -1) break;
      attrs[name] = decodeXmlEntities(attrSrc.slice(valStart, valEnd));
      i = valEnd + 1;
    }
  }
  return attrs;
}

/**
 * Parse an XML document into a clean DOM-free tree.
 * Rejects `<!DOCTYPE` and `<!ENTITY` to guarantee XXE & Billion Laughs safety,
 * and enforces strict node-count and nesting-depth caps.
 */
export function parseXml(xml: string, options: { maxNodes?: number; maxDepth?: number } = {}): XmlElement {
  assertXmlSafe(xml);
  const maxNodes = options.maxNodes ?? 500_000;
  const maxDepth = options.maxDepth ?? 128;
  let nodeCount = 0;

  // Strip BOM if present
  const src = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  const len = src.length;
  let pos = 0;

  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const parseAttrs = parseXmlAttrs;

  const appendText = (el: XmlElement, chunk: string): void => {
    if (!chunk) return;
    el.text += chunk;
    if (!el.nodes) el.nodes = [];
    el.nodes.push(chunk);
  };

  while (pos < len) {
    const lt = src.indexOf('<', pos);
    if (lt === -1) {
      if (stack.length > 0 && pos < len) {
        appendText(stack[stack.length - 1], decodeXmlEntities(src.slice(pos)));
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      appendText(stack[stack.length - 1], decodeXmlEntities(src.slice(pos, lt)));
    }

    // Comment <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('Malformed XML: unterminated comment');
      pos = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end === -1) throw new Error('Malformed XML: unterminated CDATA');
      if (stack.length > 0) {
        appendText(stack[stack.length - 1], src.slice(lt + 9, end));
      }
      pos = end + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) throw new Error('Malformed XML: unterminated processing instruction');
      pos = end + 2;
      continue;
    }

    // Find closing `>` respecting quotes
    let gt = lt + 1;
    let inQuote: '"' | "'" | null = null;
    while (gt < len) {
      const ch = src[gt];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) {
      throw new Error('Malformed XML: unterminated tag');
    }

    const inner = src.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (!inner) continue;

    // Closing tag </tag>
    if (inner.startsWith('/')) {
      const closeTag = inner.slice(1).trim();
      const top = stack.pop();
      if (!top) {
        throw new Error(`Malformed XML: unexpected closing tag </${closeTag}>`);
      }
      if (top.tag !== closeTag) {
        throw new Error(`Malformed XML: mismatched closing tag </${closeTag}> for <${top.tag}>`);
      }
      continue;
    }

    const selfClosing = inner.endsWith('/');
    const body = selfClosing ? inner.slice(0, -1).trim() : inner;
    const spaceIdx = body.search(/[\s]/);
    const tag = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
    const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);

    nodeCount++;
    if (nodeCount > maxNodes) {
      throw new Error(`XML security error: exceeded maximum node limit (${maxNodes})`);
    }

    const elem: XmlElement = {
      tag,
      attrs: attrStr ? parseAttrs(attrStr) : {},
      children: [],
      text: '',
      nodes: [],
    };

    if (stack.length > 0) {
      const parent = stack[stack.length - 1];
      parent.children.push(elem);
      if (!parent.nodes) parent.nodes = [];
      parent.nodes.push(elem);
    } else if (!root) {
      root = elem;
    } else {
      throw new Error(`Malformed XML: multiple root elements (<${root.tag}> and <${elem.tag}>)`);
    }

    if (!selfClosing) {
      if (stack.length + 1 > maxDepth) {
        throw new Error(`XML security error: exceeded maximum nesting depth (${maxDepth})`);
      }
      stack.push(elem);
    }
  }

  if (stack.length > 0) {
    throw new Error(`Malformed XML: unclosed tag <${stack[stack.length - 1].tag}>`);
  }
  if (!root) {
    throw new Error('Malformed XML: empty document');
  }
  return root;
}

export function findChild(el: XmlElement, tag: string): XmlElement | undefined {
  return el.children.find((c) => c.tag === tag || c.tag.endsWith(':' + tag));
}

export function findChildren(el: XmlElement, tag: string): XmlElement[] {
  return el.children.filter((c) => c.tag === tag || c.tag.endsWith(':' + tag));
}

export function findAllDescendants(el: XmlElement, tag: string, out: XmlElement[] = []): XmlElement[] {
  for (const c of el.children) {
    if (c.tag === tag || c.tag.endsWith(':' + tag)) {
      out.push(c);
    }
    findAllDescendants(c, tag, out);
  }
  return out;
}

/** Return direct text plus child text in document order (useful for Prism `<Title>`/`<d>` or OOXML `<si>` nodes). */
export function getAllText(el: XmlElement): string {
  if (el.nodes && el.nodes.length > 0) {
    let out = '';
    for (const node of el.nodes) {
      out += typeof node === 'string' ? node : getAllText(node);
    }
    return out;
  }
  if (el.children.length === 0) return el.text;
  let out = el.text;
  for (const c of el.children) {
    out += getAllText(c);
  }
  return out;
}
