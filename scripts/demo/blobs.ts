// Acesso ao banco de PRODUÇÃO (Netlify Blobs) para o seed demonstrativo.
//
// Em produção o SQLite roda em memória na função e o estado completo é um
// snapshot JSON persistido no Netlify Blobs (store "barbearia-dados",
// chave "banco-principal" — ver src/lib/storage). Este módulo baixa esse
// snapshot para um banco temporário local, onde o seed opera, e devolve a
// gravação com trava otimista (onlyIfMatch no ETag), do mesmo jeito que o
// próprio aplicativo faz — nunca sobrescreve uma escrita concorrente.
//
// Credenciais: NETLIFY_AUTH_TOKEN (Personal Access Token do Netlify, com
// escopo de site) lida SEMPRE do ambiente. O valor nunca é impresso,
// registrado em log ou incluído em commit.
//
//   BARBEARIA_NETLIFY_SITE (opcional) -> subdomínio do site
//   padrão: sitebarbearia-pqmq.netlify.app
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getStore, type Store } from "@netlify/blobs";
import type { DatabaseSnapshot } from "@/lib/storage/snapshot";

/** Subdomínio padrão do site de produção (sobrescreível por ambiente). */
export const DEFAULT_NETLIFY_SITE = "sitebarbearia-pqmq.netlify.app";
/** Store/chave do snapshot do banco (espelha src/lib/storage). */
export const PROD_STORE = "barbearia-dados";
export const PROD_KEY = "banco-principal";

let cachedToken: string | null | undefined;
let cachedSiteId: string | undefined;

/** Modo produção? (flag --blobs na linha de comando). */
export function wantsBlobs(): boolean {
  return process.argv.includes("--blobs");
}

/** Lê o token do ambiente SEM nunca retornar logs dele. */
export function requireToken(): string {
  if (cachedToken !== undefined && cachedToken !== null) return cachedToken;
  const token = process.env.NETLIFY_AUTH_TOKEN?.trim();
  if (!token) {
    console.error(
      [
        "ERRO: modo produção (--blobs) sem NETLIFY_AUTH_TOKEN.",
        "Defina a variável de ambiente NETLIFY_AUTH_TOKEN (Personal Access",
        "Token do Netlify com escopo de site) antes de rodar o comando.",
        "Nada foi gravado.",
      ].join("\n")
    );
    process.exit(1);
  }
  cachedToken = token;
  return token;
}

/** Resolve o id do site pela API do Netlify (com o token). */
async function resolveSiteId(token: string): Promise<string> {
  if (cachedSiteId) return cachedSiteId;
  const subdomain = process.env.BARBEARIA_NETLIFY_SITE || DEFAULT_NETLIFY_SITE;
  const res = await fetch(
    `https://api.netlify.com/api/v1/sites/${encodeURIComponent(subdomain)}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    console.error(
      `ERRO: não foi possível consultar o site "${subdomain}" na API do Netlify (HTTP ${res.status}). ` +
        "Verifique o token e o escopo. Nada foi gravado."
    );
    process.exit(1);
  }
  const site = (await res.json()) as { id?: string };
  if (!site.id) {
    console.error("ERRO: a API do Netlify não retornou o id do site. Nada foi gravado.");
    process.exit(1);
  }
  cachedSiteId = site.id;
  return site.id;
}

/** Store da produção com consistência forte. */
export async function openProdStore(): Promise<Store> {
  const token = requireToken();
  const siteID = await resolveSiteId(token);
  return getStore({ name: PROD_STORE, siteID, token, consistency: "strong" });
}

export type RemoteSnapshot = { data: DatabaseSnapshot; etag: string | null };

/** Baixa o snapshot atual da produção. null = chave inexistente. */
export async function readRemoteSnapshot(
  store: Store
): Promise<RemoteSnapshot | null> {
  const entry = await store.getWithMetadata(PROD_KEY, {
    type: "json",
    consistency: "strong",
  });
  if (!entry || !entry.data) return null;
  return { data: entry.data as DatabaseSnapshot, etag: entry.etag ?? null };
}

/**
 * Grava o snapshot com trava: só sobrescreve se o ETag lido ainda valer.
 * Retorna false quando outra instância gravou entre a leitura e a gravação
 * (o chamador deve reler e tentar de novo).
 */
export async function writeRemoteSnapshot(
  store: Store,
  snapshot: DatabaseSnapshot,
  etag: string | null
): Promise<boolean> {
  const result = await store.setJSON(
    PROD_KEY,
    snapshot,
    etag ? { onlyIfMatch: etag } : { onlyIfNew: true }
  );
  return Boolean(result.modified);
}

/* ------------------------------------------------------------------ */
/* Backup antes de qualquer escrita                                    */
/* ------------------------------------------------------------------ */

/**
 * Backup do snapshot atual, ANTES de qualquer gravação:
 *   1. arquivo local em `backups/banco-principal-<ts>.json` (fora do git);
 *   2. cópia também no Blobs, na chave `banco-principal-backup-<ts>`
 *      (sobrevive à perda da máquina).
 * Retorna os dois destinos (sem dados sensíveis — é o estado do site).
 */
export async function backupRemoteSnapshot(
  store: Store,
  snapshot: DatabaseSnapshot
): Promise<{ file: string; blobKey: string }> {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.resolve(process.cwd(), "backups");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `banco-principal-${ts}.json`);
  fs.writeFileSync(file, JSON.stringify(snapshot, null, 2), "utf8");

  const blobKey = `banco-principal-backup-${ts}`;
  await store.setJSON(blobKey, snapshot);

  return { file, blobKey };
}

/* ------------------------------------------------------------------ */
/* Banco temporário local que recebe o snapshot da produção            */
/* ------------------------------------------------------------------ */

/**
 * Caminho do arquivo de banco temporário usado pelo seed no modo produção.
 * Definido como BARBEARIA_DB_PATH ANTES do primeiro getDb() — assim o
 * app abre um SQLite em arquivo local (nunca memória) e o snapshot da
 * produção é aplicado nele.
 */
export function prepareTempDbPath(): string {
  const dir = path.join(os.tmpdir(), "barbearia-seed-prod");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "seed.db");
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = file + suffix;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }
  process.env.BARBEARIA_DB_PATH = file;
  return file;
}
