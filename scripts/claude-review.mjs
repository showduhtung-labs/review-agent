import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const KEPT = { lenient: ["CONFIRMED", "UNSURE"], strict: ["CONFIRMED"] };

export const SEVERITY = {
  critical: "🔴 Critical",
  major: "🟠 Major",
  minor: "🟡 Minor",
  nitpick: "🧹 Nitpick",
};

const SEVERITY_ORDER = Object.keys(SEVERITY);
const SIDES = new Set(["RIGHT", "LEFT"]);
const VOTES = new Set(["CONFIRMED", "UNSURE", "REFUTED"]);
export const MAX_CHECKED = 30;
const MAX_TEXT = 4000;
const MAX_TITLE = 160;
const MAX_PATH = 300;
const MAX_BODY = 60000;
const MAX_OVERFLOW = 20;

const SECRETS = [
  [/gh[pousr]\\?_[A-Za-z0-9]{36,}/g, "[REDACTED_GITHUB_TOKEN]"],
  [/github\\?_pat\\?_(?:\\?[A-Za-z0-9_]){11,}/g, "[REDACTED_GITHUB_TOKEN]"],
  [/sk\\?-ant\\?-(?:\\?[A-Za-z0-9_-]){20,}/g, "[REDACTED_ANTHROPIC_KEY]"],
  [/(?:AKIA|ASIA)[A-Z0-9]{16}/g, "[REDACTED_AWS_KEY_ID]"],
  [/xox[abpsr]\\?-(?:\\?[A-Za-z0-9-]){10,}/g, "[REDACTED_SLACK_TOKEN]"],
  [
    /eyJ(?:\\?[A-Za-z0-9_-]){10,}\\?\.eyJ(?:\\?[A-Za-z0-9_-]){10,}\\?\.(?:\\?[A-Za-z0-9_-]){10,}/g,
    "[REDACTED_JWT]",
  ],
];

const INVISIBLE = [
  [0x00ad, 0x00ad],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x2069],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
];

const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200b);

const hidden = (code) =>
  (code <= 0x1f && code !== 0x09 && code !== 0x0a) ||
  (code >= 0x7f && code <= 0x9f) ||
  INVISIBLE.some(([from, to]) => code >= from && code <= to);

const printable = (code) =>
  code >= 32 && code <= 126 ? String.fromCharCode(code) : "";

const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;

function inlineSegments(line) {
  const parts = [];
  let prose = "";
  let at = 0;
  while (at < line.length) {
    if (line[at] !== "`") {
      prose += line[at++];
      continue;
    }
    let end = at;
    while (line[end] === "`") end++;
    const run = end - at;
    const escaped = at > 0 && line[at - 1] === "\\";
    let close = -1;
    for (let look = end; !escaped && look < line.length; ) {
      if (line[look] !== "`") {
        look++;
        continue;
      }
      let stop = look;
      while (line[stop] === "`") stop++;
      if (stop - look === run) {
        close = look;
        break;
      }
      look = stop;
    }
    if (close === -1) {
      prose += line.slice(at, end);
      at = end;
      continue;
    }
    parts.push(
      { code: false, text: prose },
      { code: true, text: line.slice(at, close + run) },
    );
    prose = "";
    at = close + run;
  }
  parts.push({ code: false, text: prose });
  return parts;
}

export function segments(text) {
  const lines = text.split("\n");
  const parts = [];
  for (let at = 0; at < lines.length; at++) {
    const open = lines[at].match(FENCE);
    const closing = open
      ? lines.findIndex(
          (line, index) =>
            index > at &&
            new RegExp(`^ {0,3}\\${open[1][0]}{${open[1].length},}\\s*$`).test(
              line,
            ),
        )
      : -1;
    if (closing !== -1) {
      parts.push({ code: true, text: lines.slice(at, closing + 1).join("\n") });
      at = closing;
    } else parts.push(...inlineSegments(lines[at]));
    if (at < lines.length - 1) parts.push({ code: false, text: "\n" });
  }
  return parts;
}

const prose = (text) => {
  let out = text
    .replace(/&#(\d+);/g, (_, dec) => printable(Number.parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      printable(Number.parseInt(hex, 16)),
    );
  out = [...out].filter((ch) => !hidden(ch.codePointAt(0))).join("");
  for (let before = ""; before !== out; ) {
    before = out;
    out = out.replace(/<!--[\s\S]*?-->/g, "");
  }
  return out
    .replace(/(?<!\\)`/g, "\\`")
    .replace(/^( {0,3})~~~/gm, "$1\\~~~")
    .replace(
      /!\[[^\]\n]*\]\(\s*<?([^)\s>]*)>?[^)]*\)/g,
      (_, url) => `image \`${url.replace(/`/g, "")}\``,
    )
    .replace(/!\[[^\]\n]*\]\[([^\]\n]*)\]/g, "image [$1]")
    .replace(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm, "")
    .replace(/<[A-Za-z][^<>]*>/g, (tag) =>
      tag.replace(
        /\s(?:alt|title|aria-label|placeholder|data-[a-zA-Z0-9-]+)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
        "",
      ),
    )
    .replace(/(\[[^\]]*\]\([^)\s]+)\s+(?:"[^"]*"|'[^']*')/g, "$1");
};

const redact = (text) =>
  SECRETS.reduce(
    (out, [pattern, replacement]) => out.replace(pattern, replacement),
    text,
  );

function clean(visible) {
  let out = "";
  let pending = "";
  for (const part of segments(visible)) {
    if (part.code) {
      out += prose(pending) + part.text;
      pending = "";
    } else pending += part.text;
  }
  return redact(
    redact(out + prose(pending))
      .replace(/<(?=[A-Za-z/!?])/g, `<${ZERO_WIDTH_SPACE}`)
      .replace(/&(?=[#A-Za-z])/g, `&${ZERO_WIDTH_SPACE}`)
      .replace(/!\[/g, `!${ZERO_WIDTH_SPACE}[`)
      .replace(/@(?=[A-Za-z0-9])/g, `@${ZERO_WIDTH_SPACE}`),
  );
}

export function sanitize(text, limit = MAX_TEXT) {
  const chars = [
    ...redact(
      [...String(text ?? "")]
        .filter((ch) => !hidden(ch.codePointAt(0)))
        .join(""),
    ),
  ];
  return chars.length > limit
    ? `${clean(chars.slice(0, limit).join(""))}…`
    : clean(chars.join(""));
}

export function sanitizeTitle(title) {
  const visible = [...String(title ?? "").replace(/[🔴🟠🟡🧹🔵*\n]/gu, " ")]
    .filter((ch) => !hidden(ch.codePointAt(0)))
    .join("");
  const plain = redact(visible).replace(/\s+/g, " ").trim();
  let cut = [...plain].slice(0, MAX_TITLE);
  let short = clean(cut.join("")).trim();
  while ([...short].length > MAX_TITLE) {
    cut = cut.slice(0, cut.length - ([...short].length - MAX_TITLE));
    short = clean(cut.join("")).trim();
  }
  return [...short].length >= 3 ? short : "Untitled finding";
}

const sanitizePath = (path) =>
  sanitize(String(path ?? "").replace(/[`\n]/g, ""), MAX_PATH);

export function lastStructuredOutput(executionFile) {
  const messages = JSON.parse(readFileSync(executionFile, "utf8"));
  const result = [...messages].reverse().find((m) => m && m.type === "result");
  if (
    !result?.structured_output ||
    typeof result.structured_output !== "object"
  )
    throw new Error("the session returned no structured output");
  return result.structured_output;
}

const isCandidate = (f) =>
  f &&
  typeof f === "object" &&
  typeof f.file === "string" &&
  f.file !== "" &&
  f.file.length <= MAX_PATH &&
  ![...f.file].some((ch) => hidden(ch.codePointAt(0))) &&
  Number.isInteger(f.line) &&
  f.line > 0 &&
  SIDES.has(f.side) &&
  Object.hasOwn(SEVERITY, f.severity) &&
  typeof f.title === "string";

export function selectCandidates(output) {
  if (!output || !Array.isArray(output.findings))
    throw new Error("the finder returned no findings list");
  const valid = output.findings.filter(isCandidate);
  if (output.findings.length > 0 && valid.length === 0)
    throw new Error(
      `the finder returned ${output.findings.length} candidates and none was well formed`,
    );
  const ordered = valid
    .map((f, at) => ({ f, at }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER.indexOf(a.f.severity) -
          SEVERITY_ORDER.indexOf(b.f.severity) || a.at - b.at,
    )
    .map(({ f }) => f);
  const candidates = ordered.slice(0, MAX_CHECKED).map((f, index) => ({
    index,
    file: f.file,
    line: f.line,
    side: f.side,
    severity: f.severity,
    title: sanitizeTitle(f.title),
    failure_scenario: sanitize(f.failure_scenario),
    evidence: sanitize(f.evidence),
  }));
  return {
    candidates,
    returned: output.findings.length,
    malformed: output.findings.length - valid.length,
    overflow: ordered
      .slice(MAX_CHECKED, MAX_CHECKED + MAX_OVERFLOW)
      .map((f) => ({
        file: sanitizePath(f.file),
        line: f.line,
        severity: f.severity,
        title: sanitizeTitle(f.title),
      })),
    overflowMore: Math.max(0, ordered.length - MAX_CHECKED - MAX_OVERFLOW),
    summary: sanitize(typeof output.summary === "string" ? output.summary : ""),
  };
}

export function readVotes(output, candidates) {
  if (!output || !Array.isArray(output.votes))
    throw new Error("the checker returned no votes list");
  const votes = new Map();
  for (const v of output.votes) {
    const candidate =
      v && Number.isInteger(v.index) ? candidates[v.index] : undefined;
    if (
      !candidate ||
      !VOTES.has(v.vote) ||
      v.file !== candidate.file ||
      v.line !== candidate.line
    )
      continue;
    if (!votes.has(v.index))
      votes.set(v.index, { vote: v.vote, reason: sanitize(v.reason) });
  }
  return votes;
}

const C_ESCAPES = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  '"': 34,
  "\\": 92,
};

export function unquote(path) {
  const trimmed = path.replace(/\t$/, "");
  if (!trimmed.startsWith('"')) return trimmed;
  if (!trimmed.endsWith('"') || trimmed.length < 2)
    throw new Error(`unreadable path ${trimmed}`);
  const bytes = [];
  const inner = trimmed.slice(1, -1);
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "\\") {
      bytes.push(...Buffer.from(inner[i], "utf8"));
      continue;
    }
    const octal = inner.slice(i + 1, i + 4).match(/^[0-7]{3}/);
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      i += 3;
    } else if (Object.hasOwn(C_ESCAPES, inner[i + 1])) {
      bytes.push(C_ESCAPES[inner[i + 1]]);
      i += 1;
    } else throw new Error(`unreadable path ${trimmed}`);
  }
  return Buffer.from(bytes).toString("utf8");
}

const pathOf = (header, prefix) => {
  try {
    return unquote(header).replace(prefix, "");
  } catch {
    return null;
  }
};

export function diffLines(diff) {
  const files = new Map();
  let current = null;
  let oldPath = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = null;
      oldPath = null;
    } else if (current === null && line.startsWith("--- ")) {
      oldPath = line === "--- /dev/null" ? null : pathOf(line.slice(4), /^a\//);
    } else if (current === null && line.startsWith("+++ ")) {
      const newPath =
        line === "+++ /dev/null" ? null : pathOf(line.slice(4), /^b\//);
      const path = newPath ?? oldPath;
      if (path !== null) {
        if (!files.has(path))
          files.set(path, { RIGHT: new Set(), LEFT: new Set() });
        current = files.get(path);
      }
    } else if (line.startsWith("@@ ")) {
      const hunk = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[2]);
      }
    } else if (current !== null) {
      if (line.startsWith("+")) current.RIGHT.add(newLine++);
      else if (line.startsWith("-")) current.LEFT.add(oldLine++);
      else if (line.startsWith(" ")) {
        current.RIGHT.add(newLine++);
        current.LEFT.add(oldLine++);
      }
    }
  }
  return files;
}

export const commentable = (lines, withPatch, f) =>
  withPatch.has(f.file) && lines.get(f.file)?.[f.side]?.has(f.line) === true;

const verdictLine = (verdict) =>
  verdict.vote === "CONFIRMED"
    ? "Checker: confirmed."
    : "Checker: unsure. It could not trace this to a reachable trigger, so read it as a lead, not a verdict.";

export function commentBody(finding, verdict) {
  return [
    `${SEVERITY[finding.severity]}: **${finding.title}**`,
    verdictLine(verdict),
    "",
    verdict.reason,
    "",
    finding.failure_scenario,
    "",
    "Evidence:",
    "",
    finding.evidence,
  ].join("\n");
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const listed = (f, tail) =>
  `- ${SEVERITY[f.severity]}: ${f.title} (\`${sanitizePath(f.file)}:${f.line}\`${tail ? `, ${tail}` : ""})`;

export function decide({
  candidatesOutcome,
  count,
  finder,
  candidates,
  checkConclusion,
  checkOutput,
  keep,
}) {
  const kept = KEPT[keep];
  if (!kept)
    throw new Error(`KEEP must be one of ${Object.keys(KEPT).join(", ")}`);
  if (candidatesOutcome !== "success")
    return { post: false, reason: "the finder did not produce candidates" };
  if (count === "0")
    return {
      post: true,
      kept: [],
      outside: [],
      unchecked: [],
      refuted: 0,
      finder,
    };
  if (checkConclusion !== "success")
    return { post: false, reason: "the checker did not finish" };
  let votes;
  try {
    votes = readVotes(checkOutput, candidates);
  } catch (error) {
    return { post: false, reason: error.message };
  }
  const missing = candidates.length - votes.size;
  if (missing * 2 > candidates.length)
    return {
      post: false,
      reason: `the checker voted on only ${votes.size} of ${candidates.length} candidates`,
    };
  const decision = {
    post: true,
    kept: [],
    outside: [],
    unchecked: [],
    refuted: 0,
    finder,
  };
  for (const finding of candidates) {
    const verdict = votes.get(finding.index);
    if (!verdict) decision.unchecked.push(finding);
    else if (kept.includes(verdict.vote))
      decision.kept.push({ finding, verdict });
    else decision.refuted++;
  }
  return decision;
}

export function place(decision, lines, withPatch) {
  const inline = [];
  const outside = [];
  for (const item of decision.kept)
    (commentable(lines, withPatch, item.finding) ? inline : outside).push(item);
  return { ...decision, kept: inline, outside };
}

export function reviewBody(
  decision,
  {
    headSha,
    keep,
    marker,
    prefix,
    nonce,
    requestedBy = null,
    folded = false,
    moved = false,
  },
) {
  const shown = folded
    ? [...decision.kept, ...decision.outside]
    : decision.outside;
  const total = decision.kept.length + decision.outside.length;
  const count = total === 0 ? "no findings" : plural(total, "finding");
  const { finder } = decision;
  const parts = [`**Claude review** · ${count}`, ""];
  if (finder.summary)
    parts.push(
      "What the finder read:",
      "",
      finder.summary
        .split("\n")
        .map((line) => `> ${line}`.trimEnd())
        .join("\n"),
      "",
    );
  const counts = [
    `The finder raised ${plural(finder.returned, "candidate")}`,
    finder.malformed > 0 ? `${finder.malformed} malformed` : null,
    finder.overflow.length > 0
      ? `${finder.overflow.length + (finder.overflowMore ?? 0)} past the ${MAX_CHECKED} the checker reads`
      : null,
    `the checker dropped ${decision.refuted}`,
    decision.unchecked.length > 0
      ? `${decision.unchecked.length} went without a vote`
      : null,
  ].filter(Boolean);
  parts.push(
    `Two passes: a finder listed candidate defects, then a separate checker re-read the code and voted on each. This review posts ${keep === "strict" ? "confirmed findings only" : "confirmed and unsure findings; unsure ones say so"}. ${counts.join(", ")}.`,
    "",
  );
  const sections = [];
  if (shown.length > 0)
    sections.push([
      folded
        ? moved
          ? "The reviewed commit left the pull request, so every finding is listed here instead of inline:"
          : "GitHub refused a line, so every finding is listed here instead of inline:"
        : "Not on a changed line, so not posted inline:",
      ...shown.map(
        ({ finding, verdict }) =>
          `${listed(finding, verdict.vote === "CONFIRMED" ? "confirmed" : "unsure")}\n\n  ${commentBody(finding, verdict).split("\n").join("\n  ")}`,
      ),
    ]);
  if (decision.unchecked.length > 0)
    sections.push([
      "Not checked, so not posted:",
      ...decision.unchecked.map((f) => listed(f, "not checked")),
    ]);
  if (finder.overflow.length > 0)
    sections.push([
      `Past the ${MAX_CHECKED} candidates the checker reads, so not checked:`,
      ...finder.overflow.map((f) => listed(f, "not checked")),
      ...((finder.overflowMore ?? 0) > 0
        ? [`- and ${plural(finder.overflowMore, "more candidate")}`]
        : []),
    ]);
  const footer = [
    `Reviewed commit ${headSha.slice(0, 7)}${moved ? ", which is no longer in the pull request" : ""}.${requestedBy ? ` Requested by ${sanitize(String(requestedBy).replace(/@/g, ""), 60)} with a manual run.` : ""} Pushes are not reviewed again; the owner can run claude-review by hand for another review.`,
    "",
    `<!-- ${prefix}:claude-run ${nonce} -->`,
    `<!-- ${prefix}:claude-reviewed ${headSha} -->`,
    marker,
  ].join("\n");
  let body = `${parts.join("\n")}\n`;
  let left = 0;
  for (const [heading, ...items] of sections) {
    let block = `${heading}\n`;
    for (const [at, item] of items.entries()) {
      if (
        body.length + block.length + item.length + footer.length + 200 >
        MAX_BODY
      ) {
        left += items.length - at;
        break;
      }
      block += `${item}\n`;
    }
    body += `${block}\n`;
  }
  if (left > 0)
    body += `…and ${plural(left, "more item")}, cut to fit GitHub's limit.\n\n`;
  return `${body}${footer}`;
}

export function postReview({
  repo,
  pr,
  headSha,
  keep,
  marker,
  prefix,
  nonce,
  requestedBy,
  decision,
  gh,
  wait,
}) {
  const url = `repos/${repo}/pulls/${pr}/reviews`;
  const body = (options) =>
    reviewBody(decision, {
      headSha,
      keep,
      marker,
      prefix,
      nonce,
      requestedBy,
      ...options,
    });
  const exists = () => {
    try {
      return gh(
        [
          "api",
          "--paginate",
          url,
          "--jq",
          '.[] | select(.user.login == "github-actions[bot]") | .body',
        ],
        "",
      ).includes(`${prefix}:claude-run ${nonce} `);
    } catch {
      return null;
    }
  };
  const send = (payload) => {
    try {
      gh(
        ["api", "--method", "POST", url, "--input", "-"],
        JSON.stringify(payload),
      );
      return "ok";
    } catch (error) {
      const text = `${error.stderr ?? ""}${error.message ?? ""}`;
      if (/HTTP 422/.test(text)) return "refused";
      for (let look = 0; look < 2; look++) {
        wait();
        if (exists() === true) return "ok";
      }
      throw error;
    }
  };
  const comments = decision.kept.map(({ finding, verdict }) => ({
    path: finding.file,
    line: finding.line,
    side: finding.side,
    body: commentBody(finding, verdict),
  }));
  const first = { body: body({}), event: "COMMENT", commit_id: headSha };
  if (comments.length > 0) first.comments = comments;
  if (send(first) === "ok") return "posted";
  if (
    comments.length > 0 &&
    send({
      body: body({ folded: true }),
      event: "COMMENT",
      commit_id: headSha,
    }) === "ok"
  )
    return "folded";
  const head = gh(
    ["api", `repos/${repo}/pulls/${pr}`, "--jq", ".head.sha"],
    "",
  ).trim();
  if (head === headSha)
    throw new Error(
      `GitHub refused the review on ${headSha}, which is still the pull request's head`,
    );
  if (
    send({
      body: body({ folded: comments.length > 0, moved: true }),
      event: "COMMENT",
    }) === "ok"
  )
    return "moved";
  throw new Error(
    "GitHub refused the review on the reviewed commit and on the head",
  );
}

const runGh = (args, input) =>
  execFileSync("gh", args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 1 << 28,
  });

const pause = () => execFileSync("sleep", ["15"]);

function candidatesCommand(env) {
  const output = lastStructuredOutput(env.FIND_EXECUTION_FILE);
  const selected = selectCandidates(output);
  rmSync(env.FIND_EXECUTION_FILE, { force: true });
  writeFileSync(
    join(env.REVIEW_DIR, "candidates.json"),
    `${JSON.stringify(selected.candidates, null, 1)}\n`,
  );
  const finder = {
    summary: selected.summary,
    returned: selected.returned,
    malformed: selected.malformed,
    overflow: selected.overflow,
    overflowMore: selected.overflowMore,
  };
  appendFileSync(
    env.GITHUB_OUTPUT,
    `count=${selected.candidates.length}\nfinder=${Buffer.from(JSON.stringify(finder)).toString("base64")}\n`,
  );
  return 0;
}

function postCommand(env, { gh = runGh, wait = pause } = {}) {
  const ready = env.CANDIDATES_OUTCOME === "success";
  const candidates = ready
    ? JSON.parse(readFileSync(join(env.REVIEW_DIR, "candidates.json"), "utf8"))
    : [];
  const finder = ready
    ? JSON.parse(Buffer.from(env.FINDER ?? "", "base64").toString("utf8"))
    : null;
  let checkOutput = null;
  if (env.CHECK_CONCLUSION === "success") {
    try {
      checkOutput = lastStructuredOutput(env.CHECK_EXECUTION_FILE);
    } catch {
      checkOutput = null;
    }
  }
  const decision = decide({
    candidatesOutcome: env.CANDIDATES_OUTCOME,
    count: env.COUNT,
    finder,
    candidates,
    checkConclusion: env.CHECK_CONCLUSION,
    checkOutput,
    keep: env.KEEP,
  });
  if (!decision.post) {
    process.stdout.write(
      `::error::Nothing posted: ${decision.reason}. The review can run again.\n`,
    );
    return 1;
  }
  const withPatch = new Set(
    gh(
      [
        "api",
        "--paginate",
        `repos/${env.REPO}/pulls/${env.PR}/files`,
        "--jq",
        ".[] | select(.patch) | .filename",
      ],
      "",
    )
      .split("\n")
      .filter(Boolean),
  );
  const placed = place(
    decision,
    diffLines(readFileSync(env.LINES_DIFF, "utf8")),
    withPatch,
  );
  const how = postReview({
    repo: env.REPO,
    pr: env.PR,
    headSha: env.HEAD_SHA,
    keep: env.KEEP,
    marker: env.MARKER,
    prefix: env.MARKER_PREFIX,
    nonce: `${env.RUN_ID}/${env.RUN_ATTEMPT}`,
    requestedBy: env.EVENT === "workflow_dispatch" ? env.ACTOR : null,
    decision: placed,
    gh,
    wait,
  });
  if (how === "folded")
    process.stdout.write(
      "::warning::GitHub refused a line; the findings are in the summary.\n",
    );
  if (how === "moved")
    process.stdout.write(
      "::warning::The reviewed commit left the pull request; the review is on its head.\n",
    );
  return 0;
}

export const COMMANDS = { candidates: candidatesCommand, post: postCommand };

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = COMMANDS[process.argv[2]];
  if (!command) {
    process.stderr.write(
      "usage: claude-review.mjs (candidates | post), configured by the environment\n",
    );
    process.exitCode = 2;
  } else process.exitCode = command(process.env);
}
