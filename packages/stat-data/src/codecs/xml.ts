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
}

export function escapeXml(value: string): string {
  return value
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

/**
 * Parse an XML document into a clean DOM-free tree.
 * Rejects `<!DOCTYPE` and `<!ENTITY` to guarantee XXE & Billion Laughs safety,
 * and enforces strict node-count and nesting-depth caps.
 */
export function parseXml(xml: string, options: { maxNodes?: number; maxDepth?: number } = {}): XmlElement {
  if (FORBIDDEN_DTD_RE.test(xml)) {
    throw new Error('XML security error: DOCTYPE and ENTITY declarations are forbidden (XXE protection)');
  }
  const maxNodes = options.maxNodes ?? 500_000;
  const maxDepth = options.maxDepth ?? 128;
  let nodeCount = 0;

  // Strip BOM if present
  const src = xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
  const len = src.length;
  let pos = 0;

  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const parseAttrs = (attrSrc: string): Record<string, string> => {
    const attrs: Record<string, string> = {};
    const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(attrSrc)) !== null) {
      attrs[m[1]] = decodeXmlEntities(m[2] ?? m[3] ?? '');
    }
    return attrs;
  };

  while (pos < len) {
    const lt = src.indexOf('<', pos);
    if (lt === -1) {
      if (stack.length > 0 && pos < len) {
        stack[stack.length - 1].text += decodeXmlEntities(src.slice(pos));
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      stack[stack.length - 1].text += decodeXmlEntities(src.slice(pos, lt));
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
        stack[stack.length - 1].text += src.slice(lt + 9, end);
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
    };

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(elem);
    } else if (!root) {
      root = elem;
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

/** Return direct text plus concatenated child text (useful for Prism `<d>` or OOXML `<si>` nodes). */
export function getAllText(el: XmlElement): string {
  if (el.children.length === 0) return el.text;
  let out = el.text;
  for (const c of el.children) {
    out += getAllText(c);
  }
  return out;
}
