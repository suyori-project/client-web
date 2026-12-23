#!/usr/bin/env node
// Static provider-agnosticism gate for Suyori Client Web.
// Enforces zero hardcoded provider names, concrete plugin IDs, /plugins/<id>
// routes, legacy plugin-runner upstream references, or third-party runtime CDN
// URLs across src/, nginx.conf.template, vite.config.ts, Dockerfile, and index.html.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const DEFAULT_TARGETS = [
  "src",
  "index.html",
  "nginx.conf.template",
  "vite.config.ts",
  "Dockerfile",
];

const IGNORED_DIRS = new Set(["__tests__", "node_modules", "dist", ".git"]);
const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".css",
  ".html",
  ".template",
  ".json",
  ".yaml",
  ".yml",
]);

const PROVIDER_NAMES = [
  "anilist",
  "myanimelist",
  "simkl",
  "trakt",
  "tmdb",
  "themoviedb",
  "tvdb",
  "thetvdb",
  "anidb",
  "newznab",
  "torznab",
  "prowlarr",
  "opensubtitles",
  "aniskip",
  "discord",
  "kitsu",
  "imdb",
  "fanart",
  "jellyfin",
  "plex",
  "webdav",
];

const ALLOWED_URLS = [
  "http://127.0.0.1",
  "http://localhost",
  "http://$core_upstream",
  "http://$media_relay_upstream",
  "http://$worker_upstream",
  "http://www.w3.org/2000/svg",
];

const RULES = [
  {
    name: "hardcoded-provider-name",
    pattern: new RegExp(`\\b(${PROVIDER_NAMES.join("|")})\\b`, "gi"),
  },
  {
    name: "hardcoded-plugin-id",
    pattern:
      /\b(?:library|metadata|catalog|recommendation|source|indexer|intel|enrichment|subtitles|presence|notify|identity|mapping|storage)_[a-z][a-z0-9_]*\b/g,
  },
  {
    name: "hardcoded-plugin-route",
    pattern: /\/plugins\/[a-z0-9_-]+/gi,
  },
  {
    name: "legacy-plugin-runner-upstream",
    pattern: /\bSUYORI_PLUGIN_RUNNER_(?:UPSTREAM|TARGET)\b/g,
  },
  {
    name: "external-http-url",
    pattern: /https?:\/\/[^\s"'`)<>]+/gi,
    allow: (match) => ALLOWED_URLS.some((prefix) => match.startsWith(prefix)),
  },
];

export function scanContent(filePath, content) {
  const findings = [];
  const lines = content.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      let match;
      while ((match = rule.pattern.exec(line)) !== null) {
        if (rule.allow && rule.allow(match[0])) continue;
        findings.push({
          file: filePath,
          line: index + 1,
          rule: rule.name,
          match: match[0],
        });
      }
    }
  }
  return findings;
}

function collectFiles(targetPath, acc) {
  let stats;
  try {
    stats = statSync(targetPath);
  } catch {
    return;
  }
  if (stats.isDirectory()) {
    for (const entry of readdirSync(targetPath).sort()) {
      if (IGNORED_DIRS.has(entry)) continue;
      collectFiles(path.join(targetPath, entry), acc);
    }
    return;
  }
  const base = path.basename(targetPath);
  const ext = path.extname(targetPath);
  if (base === "Dockerfile" || TEXT_EXTENSIONS.has(ext)) {
    acc.push(targetPath);
  }
}

export function scanRepository(rootDir = REPO_ROOT, targets = DEFAULT_TARGETS) {
  const files = [];
  for (const target of targets) {
    collectFiles(path.join(rootDir, target), files);
  }
  const findings = [];
  for (const file of files) {
    const relative = path.relative(rootDir, file).split(path.sep).join("/");
    const content = readFileSync(file, "utf8");
    findings.push(...scanContent(relative, content));
  }
  return { filesScanned: files.length, findings };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const { filesScanned, findings } = scanRepository();
  if (findings.length > 0) {
    console.error(
      `Provider-agnosticism check failed (${findings.length} violation${findings.length === 1 ? "" : "s"} across ${filesScanned} files):`,
    );
    for (const finding of findings) {
      console.error(
        `  ${finding.file}:${finding.line} [${finding.rule}] ${finding.match}`,
      );
    }
    process.exit(1);
  }
  console.log(
    `Provider-agnosticism check passed (${filesScanned} files scanned, 0 violations).`,
  );
}
