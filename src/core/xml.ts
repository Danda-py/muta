/**
 * Parser XML minimale, condiviso dal motore dati e dai fogli di calcolo.
 *
 * Legge elementi, attributi, testo, commenti e CDATA, e rifiuta il documento
 * malformato invece di indovinare. Non gestisce DTD né entità esotiche: serve
 * a leggere XML generato da programmi, non il web.
 *
 * La mappa è dichiarata e reversibile: oggetti → elementi, liste → `<item>`
 * ripetuti, attributi → chiavi `@nome` (con il prefisso del namespace, es.
 * `@r:id`), testo misto → `#text`.
 */

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export function parseXml(text: string): unknown {
  const source = text.replace(/<\?[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  let index = 0;
  const fail: (why: string) => never = (why) => {
    throw new Error(`XML non valido: ${why}`);
  };
  const decode = (value: string): string =>
    value
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&");
  const skipSpace = (): void => {
    while (index < source.length && /\s/.test(source[index])) index += 1;
  };

  const parseElement = (): XmlNode => {
    if (source[index] !== "<") fail(`atteso '<' in posizione ${index}`);
    index += 1;
    const nameMatch = /^[^\s/>]+/.exec(source.slice(index));
    if (!nameMatch) fail("elemento senza nome");
    const name = nameMatch![0];
    index += name.length;

    const attrs: Record<string, string> = {};
    for (;;) {
      skipSpace();
      if (source.startsWith("/>", index)) {
        index += 2;
        return { name, attrs, children: [], text: "" };
      }
      if (source[index] === ">") {
        index += 1;
        break;
      }
      const attr = /^([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/.exec(source.slice(index));
      if (!attr) fail(`attributo non valido in <${name}>`);
      attrs[attr![1]] = decode(attr![3] ?? attr![4] ?? "");
      index += attr![0].length;
    }

    const node: XmlNode = { name, attrs, children: [], text: "" };
    let buffer = "";
    while (index < source.length) {
      if (source.startsWith("<![CDATA[", index)) {
        const end = source.indexOf("]]>", index);
        if (end < 0) fail("CDATA non chiuso");
        buffer += source.slice(index + 9, end);
        index = end + 3;
        continue;
      }
      if (source.startsWith("</", index)) {
        const end = source.indexOf(">", index);
        if (end < 0) fail("chiusura troncata");
        const closing = source.slice(index + 2, end).trim();
        if (closing !== name) fail(`chiuso <${closing}> invece di <${name}>`);
        index = end + 1;
        node.text = buffer;
        return node;
      }
      if (source[index] === "<") {
        node.children.push(parseElement());
        continue;
      }
      buffer += source[index];
      index += 1;
    }
    return fail(`<${name}> non chiuso`);
  };

  let root: XmlNode | null = null;
  while (index < source.length) {
    skipSpace();
    if (index >= source.length) break;
    if (source[index] !== "<") fail("testo fuori dall'elemento radice");
    if (root) fail("più di un elemento radice");
    root = parseElement();
  }
  if (!root) fail("nessun elemento");
  return fromNode(root as XmlNode);
}

function fromNode(node: XmlNode): unknown {
  const value: Record<string, unknown> = {};
  for (const [key, attr] of Object.entries(node.attrs)) value[`@${key}`] = attr;

  const groups = new Map<string, XmlNode[]>();
  for (const child of node.children) {
    const list = groups.get(child.name) ?? [];
    list.push(child);
    groups.set(child.name, list);
  }
  for (const [key, list] of groups) {
    value[key] = list.length === 1 ? fromNode(list[0]) : list.map((child) => fromNode(child));
  }

  const text = node.text.trim();
  if (Object.keys(value).length === 0) return text;
  if (text) value["#text"] = text;
  return value;
}
