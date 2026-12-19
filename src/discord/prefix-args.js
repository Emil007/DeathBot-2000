/**
 * Textbefehle in Slash-Schreibweise verstehen:
 *   !kill name:Ozzy Osbourne datum:2026-12-31
 *   !aka add name:Ozzy Osbourne alias:Prince of Darkness
 *
 * Enthalten die Argumente "option:wert"-Teile, die zu den Slash-Optionen des
 * Befehls passen, wird eine Slash-Interaktion nachgebildet und der eigene
 * parseSlash() des Befehls aufgerufen. Damit bekommt run() exakt dieselben
 * Argumente wie bei /kill … – ohne dass jeder Befehl selbst parsen muss.
 * Passt nichts, bleiben die Argumente unverändert.
 */

function optionNames(cmd) {
  const names = new Set();
  for (const o of cmd.options || []) names.add(o.name);
  for (const sub of cmd.subcommands || []) for (const o of sub.options || []) names.add(o.name);
  return names;
}

function optionType(cmd, sub, name) {
  const pool = sub ? (cmd.subcommands || []).find((s) => s.name === sub)?.options || [] : cmd.options || [];
  return pool.find((o) => o.name === name)?.type || "STRING";
}

/** Teilt Tokens in { lead: [...], values: Map<option, string> }. */
function splitKeyed(parts, known) {
  const lead = [];
  const values = new Map();
  let current = null;
  for (const token of parts) {
    const m = /^([a-z][a-z0-9_]*):(.*)$/i.exec(token);
    const key = m && known.has(m[1].toLowerCase()) ? m[1].toLowerCase() : null;
    if (key) {
      current = key;
      values.set(key, m[2]);
      continue;
    }
    if (current) values.set(current, `${values.get(current)} ${token}`.trim());
    else lead.push(token);
  }
  return { lead, values };
}

function pickSubcommand(cmd, lead, values) {
  const subs = cmd.subcommands || [];
  if (!subs.length) return null;
  const named = lead[0] && subs.find((s) => s.name === lead[0].toLowerCase());
  if (named) {
    lead.shift();
    return named.name;
  }
  // Ohne Angabe: der erste Unterbefehl, der alle genannten Optionen kennt.
  const fit = subs.find((s) => [...values.keys()].every((k) => (s.options || []).some((o) => o.name === k)));
  return fit ? fit.name : undefined;
}

function fakeInteraction(cmd, sub, values) {
  const raw = (name) => (values.has(name) ? values.get(name) : null);
  const userFrom = (v) => {
    const id = /^<@!?(\d{15,25})>$/.exec(String(v || ""))?.[1] || (/^\d{15,25}$/.test(String(v || "")) ? v : null);
    return id ? { id: String(id) } : null;
  };
  return {
    options: {
      getSubcommand: () => sub,
      getSubcommandGroup: () => null,
      get: (name) => (values.has(name) ? { name, value: raw(name) } : null),
      getString: (name) => raw(name),
      getInteger: (name) => {
        const n = parseInt(raw(name), 10);
        return Number.isFinite(n) ? n : null;
      },
      getNumber: (name) => {
        const n = Number(raw(name));
        return raw(name) != null && Number.isFinite(n) ? n : null;
      },
      getBoolean: (name) => {
        if (!values.has(name)) return null;
        return !/^(false|nein|no|0|aus)$/i.test(String(raw(name) || "true"));
      },
      getUser: (name) => userFrom(raw(name)),
      getMember: (name) => userFrom(raw(name)),
      getMentionable: (name) => userFrom(raw(name)),
      getChannel: (name) => {
        const id = /^<#(\d{15,25})>$/.exec(String(raw(name) || ""))?.[1] || raw(name);
        return id ? { id: String(id) } : null;
      },
      getAttachment: () => null,
    },
    _optionType: (name) => optionType(cmd, sub, name),
  };
}

/**
 * @returns {string[]} Argumente für cmd.run (umgewandelt oder unverändert)
 */
function normalizePrefixArgs(cmd, parts) {
  if (!cmd || typeof cmd.parseSlash !== "function" || !parts?.length) return parts;
  const known = optionNames(cmd);
  if (!known.size) return parts;
  const { lead, values } = splitKeyed(parts, known);
  if (!values.size) return parts;
  // Ein unbekanntes "wort:" neben bekannten Optionen = Tippfehler im Optionsnamen
  // (z.B. pattern: statt term:). Lieber unverändert lassen als falsch zuordnen.
  if (parts.some((t) => /^[a-z][a-z0-9_]*:$|^[a-z][a-z0-9_]*:\S/i.test(t) && !known.has(t.split(":")[0].toLowerCase()))) {
    return parts;
  }
  const sub = pickSubcommand(cmd, lead, values);
  if (sub === undefined) return parts; // kein passender Unterbefehl: nichts raten
  // Freie Wörter vor dem ersten key: gehören zur ersten Text-Option ohne Wert
  // ("!alter Emma Vulin alter:31" → name = "Emma Vulin").
  if (lead.length) {
    const pool = sub ? (cmd.subcommands || []).find((s) => s.name === sub)?.options || [] : cmd.options || [];
    const target = pool.find((o) => !values.has(o.name) && (o.type || "STRING") === "STRING");
    if (!target) return parts;
    values.set(target.name, lead.join(" "));
  }
  try {
    const out = cmd.parseSlash(fakeInteraction(cmd, sub, values));
    return Array.isArray(out) ? out.map((x) => String(x)) : parts;
  } catch {
    return parts;
  }
}

module.exports = { normalizePrefixArgs, splitKeyed };
