//! Exact `osi-core::svg_firewall` canonical SVG sanitizer and active-content firewall.
//!
//! Produces byte-for-byte identical canonical XML and `clean_sha256` digests to
//! `OpenScienceInfra/crates/osi-core/src/svg_firewall.rs`, while strictly refusing
//! active content (`<script>`, `<animate*>`, `on*`, `javascript:`, external URLs,
//! XML processing instructions, `<!ENTITY`, and XML 1.0 invalid characters) as well as
//! lossy visual drops (`<filter>`, `<switch>`, `<mask>`, `<foreignObject>`, etc.).

use crate::sha256_hex;
use regex::Regex;
use roxmltree::{Document, Node, NodeId, ParsingOptions};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    fmt::Write,
    sync::OnceLock,
};

const SVG: &str = "http://www.w3.org/2000/svg";
const XLINK: &str = "http://www.w3.org/1999/xlink";
const XML: &str = "http://www.w3.org/XML/1998/namespace";
const MAX_DEPTH: usize = 128;
const MAX_USE_NODES: usize = 1_000_000;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SanitizedSvg {
    pub clean: String,
    pub raw_sha256: String,
    pub clean_sha256: String,
    pub dropped_visuals: Vec<String>,
    pub has_raster: bool,
}

fn invalid_msg() -> String {
    "Invalid or unsupported SVG".to_string()
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[rustfmt::skip]
const ATTRIBUTES: &[&str] = &[
    "viewBox", "preserveAspectRatio", "width", "height", "x", "y", "dx", "dy", "x1", "y1", "x2",
    "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "fr", "points", "d", "transform", "fill",
    "opacity", "stroke", "stroke-width", "stroke-opacity", "fill-opacity", "fill-rule",
    "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray",
    "stroke-dashoffset", "font-size", "font-family", "font-style", "font-weight", "font-stretch",
    "font-variant", "text-anchor", "dominant-baseline", "alignment-baseline", "baseline-shift",
    "letter-spacing", "word-spacing", "text-decoration", "textLength", "lengthAdjust", "rotate",
    "writing-mode", "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform",
    "spreadMethod", "clip-path", "clip-rule", "clipPathUnits", "color", "display", "visibility",
    "overflow", "paint-order", "vector-effect", "shape-rendering", "text-rendering",
    "image-rendering",
];

#[rustfmt::skip]
const CSS_ONLY: &[&str] = &[
    "font", "line-height", "white-space", "mix-blend-mode", "isolation", "font-variant-numeric",
    "font-feature-settings", "font-kerning", "text-transform", "background", "background-color",
];

#[rustfmt::skip]
const HARMLESS: &[&str] = &[
    "id", "class", "role", "version", "baseProfile", "lang", "tabindex", "focusable", "cursor",
    "pointer-events", "user-select", "transition", "enable-background", "zoomAndPan",
    "contentScriptType", "contentStyleType", "shape-inside", "stroke-dashadjust",
];

fn harmless(name: &str, value: &str) -> bool {
    HARMLESS.contains(&name)
        || ["on", "data-", "aria-", "-"]
            .iter()
            .any(|p| name.starts_with(p))
        || (matches!(name, "filter" | "mask" | "marker") || name.starts_with("marker-"))
            && value == "none"
}

#[rustfmt::skip]
const ELEMENTS: &[&str] = &[
    "svg", "g", "defs", "path", "rect", "line", "circle", "ellipse", "polygon", "polyline",
    "text", "tspan", "clipPath", "linearGradient", "radialGradient", "stop", "use", "image",
];

#[rustfmt::skip]
const NON_VISUAL: &[&str] = &[
    "script", "metadata", "title", "desc", "style", "animate", "animateTransform",
    "animateMotion", "animateColor", "set", "handler",
];

#[rustfmt::skip]
const UNSUPPORTED_ELEMENTS: &[&str] = &[
    "switch", "foreignObject", "filter", "mask", "pattern", "marker", "symbol", "textPath",
];

#[rustfmt::skip]
const FORBIDDEN_ACTIVE_ELEMENTS_LOWER: &[&str] = &[
    "script", "handler", "animate", "animatetransform", "animatemotion", "animatecolor", "set",
    "iframe", "embed", "object", "foreignobject",
];

fn local_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn safe_value(name: &str, value: &str) -> bool {
    static PAINT: OnceLock<Regex> = OnceLock::new();
    static COLOR: OnceLock<Regex> = OnceLock::new();
    let paint = PAINT.get_or_init(|| Regex::new(r"^url\(#([A-Za-z0-9_.-]+)\)( none)?$").unwrap());
    let color = COLOR.get_or_init(|| Regex::new(r"^(rgba?|hsla?)\([0-9 ,.%]+\)$").unwrap());
    if value.contains(['\\', ':', ';', '@', '!', '<', '{', '}'])
        || value.chars().any(char::is_control)
        || value.contains("/*")
        || (value.contains('/') && name != "font")
        || value.matches('"').count() % 2 != 0
        || value.matches('\'').count() % 2 != 0
    {
        return false;
    }
    if paint.is_match(value) {
        return matches!(name, "fill" | "stroke" | "clip-path");
    }
    let lower = value.to_ascii_lowercase();
    if lower.contains("url") || lower.contains("expression") {
        return false;
    }
    !value.contains(['(', ')'])
        || matches!(name, "transform" | "gradientTransform")
        || color.is_match(&lower)
}

fn declarations(css: &str, dropped: &mut BTreeSet<String>) -> Vec<String> {
    let mut kept = Vec::new();
    for item in css.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        let Some((name, value)) = item.split_once(':') else {
            dropped.insert("style".into());
            continue;
        };
        let name = name.trim().to_ascii_lowercase();
        let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
        if (ATTRIBUTES.contains(&name.as_str()) || CSS_ONLY.contains(&name.as_str()))
            && safe_value(&name, &value)
        {
            kept.push(format!("{name}: {value}"));
        } else if !harmless(&name, &value) {
            dropped.insert("style".into());
        }
    }
    kept
}

struct Rule<'a> {
    selector: &'a str,
    css: Vec<String>,
}

impl Rule<'_> {
    fn specificity(&self) -> usize {
        match self.selector.as_bytes()[0] {
            b'*' => 0,
            b'.' => 2,
            b'#' => 3,
            _ => 1,
        }
    }
    fn matches(&self, node: Node<'_, '_>) -> bool {
        match self.specificity() {
            0 => true,
            2 => node
                .attribute("class")
                .is_some_and(|c| c.split_ascii_whitespace().any(|c| c == &self.selector[1..])),
            3 => node.attribute("id") == Some(&self.selector[1..]),
            _ => node.tag_name().name() == self.selector,
        }
    }
}

fn stylesheet<'a>(css: &'a str, rules: &mut Vec<Rule<'a>>, dropped: &mut BTreeSet<String>) {
    static BLOCK: OnceLock<Regex> = OnceLock::new();
    static SIMPLE: OnceLock<Regex> = OnceLock::new();
    let block_re = BLOCK.get_or_init(|| Regex::new(r"\s*([^{}]+)\{([^{}]*)\}\s*").unwrap());
    let simple_re =
        SIMPLE.get_or_init(|| Regex::new(r"^(\*|[.#]?[A-Za-z][A-Za-z0-9_-]*)$").unwrap());
    let mut end = 0;
    for block in block_re.captures_iter(css) {
        let whole = block.get(0).unwrap();
        if whole.start() != end {
            break;
        }
        end = whole.end();
        let body = declarations(block.get(2).unwrap().as_str(), dropped);
        for selector in block.get(1).unwrap().as_str().split(',').map(str::trim) {
            if simple_re.is_match(selector) {
                rules.push(Rule {
                    selector,
                    css: body.clone(),
                });
            } else {
                dropped.insert("style".into());
            }
        }
    }
    if !css[end..].trim().is_empty() {
        dropped.insert("style".into());
    }
}

struct Writer<'a, 'i> {
    out: String,
    dropped: BTreeSet<String>,
    rules: Vec<Rule<'a>>,
    ids: HashMap<&'a str, Node<'a, 'i>>,
    duplicate_ids: BTreeSet<&'a str>,
    use_cost: HashMap<NodeId, usize>,
    use_nodes: usize,
    has_raster: bool,
}

fn expansion(target: Node<'_, '_>) -> usize {
    let mut count = 0;
    for node in target.descendants().filter(Node::is_element) {
        if node.tag_name().name() == "use" {
            return 0;
        }
        count += 1;
    }
    count
}

fn decode_base64_std(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.is_empty() || bytes.len() % 4 != 0 {
        return None;
    }
    let val = |b: u8| -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    for (idx, chunk) in bytes.chunks_exact(4).enumerate() {
        let is_last = idx + 1 == bytes.len() / 4;
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] == b'=' {
            if !is_last || chunk[3] != b'=' {
                return None;
            }
            break;
        }
        let c = val(chunk[2])?;
        out.push((b << 4) | (c >> 2));
        if chunk[3] == b'=' {
            if !is_last {
                return None;
            }
            break;
        }
        let d = val(chunk[3])?;
        out.push((c << 6) | d);
    }
    Some(out)
}

fn encode_base64_std(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied().unwrap_or(0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn sanitize_png_bytes(bytes: &[u8]) -> Option<Vec<u8>> {
    const SIG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() > 16 * 1024 * 1024 || !bytes.starts_with(SIG) {
        return None;
    }
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_limits(png::Limits {
        bytes: 32 * 1024 * 1024,
    });
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let reader = decoder.read_info().ok()?;
    if reader.info().animation_control.is_some() {
        return None;
    }

    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(SIG);
    let mut pos = 8usize;
    let mut first = true;
    let mut saw_idat = false;

    while pos < bytes.len() {
        if pos + 12 > bytes.len() {
            return None;
        }
        let len = u32::from_be_bytes(bytes[pos..pos + 4].try_into().ok()?) as usize;
        let end = pos.checked_add(12)?.checked_add(len)?;
        if end > bytes.len() {
            return None;
        }
        let kind = &bytes[pos + 4..pos + 8];
        if first {
            if kind != b"IHDR" || len != 13 {
                return None;
            }
            first = false;
        }
        if kind == b"IDAT" {
            saw_idat = true;
        }
        if matches!(
            kind,
            b"IHDR"
                | b"PLTE"
                | b"tRNS"
                | b"gAMA"
                | b"cHRM"
                | b"sRGB"
                | b"sBIT"
                | b"bKGD"
                | b"pHYs"
                | b"IDAT"
                | b"IEND"
        ) {
            out.extend_from_slice(&bytes[pos..end]);
        }
        pos = end;
        if kind == b"IEND" {
            if len != 0 || !saw_idat || pos != bytes.len() {
                return None;
            }
            return Some(out);
        }
    }
    None
}

fn sanitize_jpeg_bytes(bytes: &[u8]) -> Option<Vec<u8>> {
    if bytes.len() > 16 * 1024 * 1024 || bytes.len() < 4 || !bytes.starts_with(b"\xff\xd8") {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(b"\xff\xd8");
    let mut pos = 2usize;
    let mut saw_sof = false;
    let mut saw_sos = false;

    while pos < bytes.len() {
        if bytes[pos] != 0xff {
            return None;
        }
        while pos < bytes.len() && bytes[pos] == 0xff {
            pos += 1;
        }
        if pos >= bytes.len() {
            return None;
        }
        let marker = bytes[pos];
        pos += 1;
        if marker == 0x00 || marker == 0xd8 {
            return None;
        }
        if marker == 0xd9 {
            if !saw_sof || !saw_sos || pos != bytes.len() {
                return None;
            }
            out.extend_from_slice(b"\xff\xd9");
            return Some(out);
        }
        if matches!(marker, 0xd0..=0xd7 | 0x01) {
            out.push(0xff);
            out.push(marker);
            continue;
        }
        if pos + 2 > bytes.len() {
            return None;
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > bytes.len() {
            return None;
        }
        let seg_data = &bytes[pos + 2..pos + seg_len];
        if matches!(
            marker,
            0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf
        ) {
            saw_sof = true;
        }

        match marker {
            0xfe | 0xe1..=0xef => {
                pos += seg_len;
            }
            0xe0 => {
                if seg_data.len() >= 14 && &seg_data[0..5] == b"JFIF\0" {
                    out.extend_from_slice(b"\xff\xe0\x00\x10");
                    out.extend_from_slice(&seg_data[0..12]);
                    out.extend_from_slice(b"\x00\x00");
                }
                pos += seg_len;
            }
            0xda => {
                saw_sos = true;
                out.push(0xff);
                out.push(marker);
                out.extend_from_slice(&bytes[pos..pos + seg_len]);
                pos += seg_len;
                let scan_start = pos;
                while pos < bytes.len() {
                    if bytes[pos] != 0xff {
                        pos += 1;
                        continue;
                    }
                    let ff_pos = pos;
                    let mut look = pos + 1;
                    while look < bytes.len() && bytes[look] == 0xff {
                        look += 1;
                    }
                    if look >= bytes.len() {
                        return None;
                    }
                    let next_marker = bytes[look];
                    if next_marker == 0x00 || matches!(next_marker, 0xd0..=0xd7) {
                        pos = look + 1;
                    } else {
                        pos = ff_pos;
                        break;
                    }
                }
                out.extend_from_slice(&bytes[scan_start..pos]);
            }
            _ => {
                out.push(0xff);
                out.push(marker);
                out.extend_from_slice(&bytes[pos..pos + seg_len]);
                pos += seg_len;
            }
        }
    }
    None
}

fn embedded_raster(uri: &str) -> Option<String> {
    let compact: String = uri.split_ascii_whitespace().collect();
    if let Some(b64) = compact.strip_prefix("data:image/png;base64,") {
        let raw = decode_base64_std(b64)?;
        let stripped = sanitize_png_bytes(&raw)?;
        return Some(format!("data:image/png;base64,{}", encode_base64_std(&stripped)));
    }
    if let Some(b64) = compact.strip_prefix("data:image/jpeg;base64,") {
        let raw = decode_base64_std(b64)?;
        let stripped = sanitize_jpeg_bytes(&raw)?;
        return Some(format!(
            "data:image/jpeg;base64,{}",
            encode_base64_std(&stripped)
        ));
    }
    None
}

impl<'a, 'i> Writer<'a, 'i> {
    fn href(&mut self, node: Node<'a, 'i>, name: &str) -> Result<Option<String>, String> {
        let href = node
            .attribute("href")
            .or_else(|| node.attribute((XLINK, "href")))
            .unwrap_or_default();
        if name == "image" {
            let image = embedded_raster(href);
            self.has_raster |= image.is_some();
            return Ok(image);
        }
        let Some(target) = href.strip_prefix('#').filter(|id| local_id(id)) else {
            return Ok(None);
        };
        if self.duplicate_ids.contains(target) {
            return Ok(None);
        }
        let Some(&found) = self.ids.get(target) else {
            return Ok(None);
        };
        if found == node {
            return Ok(None);
        }
        let cost = *self
            .use_cost
            .entry(found.id())
            .or_insert_with(|| expansion(found));
        self.use_nodes += cost;
        if self.use_nodes > MAX_USE_NODES {
            return Err(invalid_msg());
        }
        Ok((cost > 0).then(|| href.to_owned()))
    }

    fn emit(&mut self, node: Node<'a, 'i>, depth: usize) -> Result<(), String> {
        if depth > MAX_DEPTH {
            return Err(invalid_msg());
        }
        let tag = node.tag_name();
        if tag.namespace().is_some_and(|ns| ns != SVG) {
            return Ok(());
        }
        let in_text = node
            .parent()
            .is_some_and(|p| matches!(p.tag_name().name(), "text" | "tspan"));
        let name = match tag.name() {
            "a" if in_text => "tspan",
            "a" => "g",
            name if ELEMENTS.contains(&name) => name,
            name => {
                if UNSUPPORTED_ELEMENTS.contains(&name) {
                    self.dropped.insert(name.into());
                } else if !NON_VISUAL.contains(&name) {
                    self.dropped.insert("unknown-element".into());
                }
                return Ok(());
            }
        };
        let mut href = None;
        if matches!(name, "use" | "image") {
            href = self.href(node, name)?;
            if href.is_none() {
                self.dropped.insert(name.into());
                return Ok(());
            }
        }
        write!(self.out, "<{name}").unwrap();
        if depth == 0 {
            write!(self.out, " xmlns=\"{SVG}\" xmlns:xlink=\"{XLINK}\"").unwrap();
        }
        if let Some(href) = href {
            write!(self.out, " xlink:href=\"{href}\"").unwrap();
        }
        let orig_tag = tag.name();
        let mut inline = "";
        for a in node.attributes() {
            let (key, value) = (a.name(), a.value());
            if a.namespace() == Some(XML) && key == "space" && value == "preserve" {
                self.out.push_str(" xml:space=\"preserve\"");
            }
            if a.namespace().is_some() {
                if a.namespace() == Some(XLINK)
                    && key == "href"
                    && !matches!(orig_tag, "use" | "image" | "a")
                {
                    self.dropped.insert("attribute".into());
                }
                continue;
            }
            if key == "style" {
                inline = value;
            } else if (key == "id" && local_id(value))
                || (ATTRIBUTES.contains(&key) && safe_value(key, value))
            {
                write!(self.out, " {key}=\"{}\"", escape(value)).unwrap();
            } else if !(key == "href" && matches!(orig_tag, "use" | "image" | "a"))
                && !harmless(key, value)
            {
                self.dropped.insert("attribute".into());
            }
        }
        let mut css: Vec<String> = self
            .rules
            .iter()
            .filter(|rule| rule.matches(node))
            .flat_map(|rule| rule.css.iter().cloned())
            .collect();
        css.extend(declarations(inline, &mut self.dropped));
        if !css.is_empty() {
            write!(self.out, " style=\"{}\"", escape(&css.join("; "))).unwrap();
        }
        self.out.push('>');
        for child in node.children() {
            if child.is_element() {
                self.emit(child, depth + 1)?;
            } else if child.is_text() && matches!(name, "text" | "tspan") {
                self.out.push_str(&escape(child.text().unwrap_or_default()));
            }
        }
        write!(self.out, "</{name}>").unwrap();
        Ok(())
    }
}

fn collect_kept_elements<'a, 'i>(
    node: Node<'a, 'i>,
    depth: usize,
    writer: &mut Writer<'a, 'i>,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err(invalid_msg());
    }
    let tag = node.tag_name();
    if tag.namespace().is_some_and(|ns| ns != SVG) {
        return Ok(());
    }
    let name = tag.name();
    if name == "style" {
        for text in node.children().filter_map(|n| n.text()) {
            stylesheet(text, &mut writer.rules, &mut writer.dropped);
        }
        return Ok(());
    }
    if name != "a" && !ELEMENTS.contains(&name) {
        return Ok(());
    }
    if let Some(id) = node.attribute("id").filter(|v| local_id(v)) {
        if writer.ids.contains_key(id) {
            writer.duplicate_ids.insert(id);
        } else {
            writer.ids.insert(id, node);
        }
    }
    for child in node.children().filter(Node::is_element) {
        collect_kept_elements(child, depth + 1, writer)?;
    }
    Ok(())
}

fn check_no_active_hazards(doc: &Document<'_>) -> Result<(), String> {
    for node in doc.descendants() {
        if node.is_pi() {
            return Err("SVG handoff payload rejected by SVG firewall (XML processing instruction)".to_string());
        }
        if !node.is_element() {
            continue;
        }
        let tag_lower = node.tag_name().name().to_ascii_lowercase();
        if FORBIDDEN_ACTIVE_ELEMENTS_LOWER.contains(&tag_lower.as_str()) {
            return Err(format!(
                "SVG handoff payload rejected by SVG firewall (forbidden element '<{}>')",
                node.tag_name().name()
            ));
        }
        for attr in node.attributes() {
            let attr_lower = attr.name().to_ascii_lowercase();
            if attr_lower.starts_with("on") {
                return Err(format!(
                    "SVG handoff payload rejected by SVG firewall (inline event handler '{}')",
                    attr.name()
                ));
            }
            let compact_val: String = attr
                .value()
                .chars()
                .filter(|c| !c.is_whitespace() && !c.is_control())
                .flat_map(char::to_lowercase)
                .collect();
            for scheme in ["javascript:", "vbscript:", "data:text/html", "data:image/svg"] {
                if compact_val.contains(scheme) {
                    return Err(format!(
                        "SVG handoff payload rejected by SVG firewall (forbidden URI scheme '{scheme}')"
                    ));
                }
            }
            if attr_lower == "href" {
                let trimmed_val = attr.value().trim();
                let is_local_frag = trimmed_val.starts_with('#') && local_id(&trimmed_val[1..]);
                let is_raster_data = tag_lower == "image"
                    && (compact_val.starts_with("data:image/png;base64,")
                        || compact_val.starts_with("data:image/jpeg;base64,"));
                if !is_local_frag && !is_raster_data {
                    return Err(
                        "SVG handoff payload rejected by SVG firewall (external or non-fragment href)"
                            .to_string(),
                    );
                }
            }
        }
    }
    Ok(())
}

/// Exact `osi-core::svg_firewall::sanitize_svg` canonicalizer.
pub fn sanitize_svg(bytes: &[u8]) -> Result<SanitizedSvg, String> {
    let svg = std::str::from_utf8(bytes).map_err(|_| invalid_msg())?;
    let has_entity = svg.to_ascii_uppercase().contains("<!ENTITY");
    let options = ParsingOptions {
        allow_dtd: !has_entity,
        nodes_limit: 500_000,
        ..Default::default()
    };
    let doc = Document::parse_with_options(svg, options).map_err(|_| invalid_msg())?;
    let root = doc.root_element();
    if root.tag_name().name() != "svg" || root.tag_name().namespace().is_some_and(|ns| ns != SVG) {
        return Err(invalid_msg());
    }
    let mut writer = Writer {
        out: String::with_capacity(svg.len()),
        dropped: BTreeSet::new(),
        rules: Vec::new(),
        ids: HashMap::new(),
        duplicate_ids: BTreeSet::new(),
        use_cost: HashMap::new(),
        use_nodes: 0,
        has_raster: false,
    };
    collect_kept_elements(root, 0, &mut writer)?;
    writer.rules.sort_by_key(Rule::specificity);
    writer.emit(root, 0)?;
    let clean = writer.out;
    Ok(SanitizedSvg {
        raw_sha256: sha256_hex(bytes),
        clean_sha256: sha256_hex(clean.as_bytes()),
        clean,
        dropped_visuals: writer.dropped.into_iter().collect(),
        has_raster: writer.has_raster,
    })
}

/// Validates an SVG handoff payload against both active-content hazards and lossy visual drops,
/// returning the exact `osi-core` canonical `SanitizedSvg` (and enforcing `osi.panel.svg/1` vs
/// `osi.panel.svg-raster/1` raster contract rules).
pub fn checked_svg_for_contract(bytes: &[u8], contract: &str) -> Result<SanitizedSvg, String> {
    let svg = std::str::from_utf8(bytes).map_err(|_| invalid_msg())?;
    if svg.to_ascii_uppercase().contains("<!ENTITY") {
        return Err("SVG handoff payload rejected by SVG firewall (DTD <!ENTITY> forbidden)".to_string());
    }
    let options = ParsingOptions {
        allow_dtd: true,
        nodes_limit: 500_000,
        ..Default::default()
    };
    let doc = Document::parse_with_options(svg, options).map_err(|_| invalid_msg())?;
    let root = doc.root_element();
    if root.tag_name().name() != "svg" || root.tag_name().namespace().is_some_and(|ns| ns != SVG) {
        return Err(invalid_msg());
    }
    check_no_active_hazards(&doc)?;

    let clean = sanitize_svg(bytes)?;
    if !clean.dropped_visuals.is_empty() {
        return Err(format!(
            "SVG uses features the firewall cannot keep: {}",
            clean.dropped_visuals.join(", ")
        ));
    }
    if clean.has_raster && contract == "osi.panel.svg/1" {
        return Err("SVG embeds pixels; use osi.panel.svg-raster/1".to_string());
    }
    Ok(clean)
}
