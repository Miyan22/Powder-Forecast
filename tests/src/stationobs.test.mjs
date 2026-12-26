// 画面に出す観測点の実測（src/stationobs.js・src/ui/station.js）。12/25〜26 の記録
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../legacy/harness.mjs';
import { cardStation, loadStation, parseStation, summarizeStation } from '../../src/stationobs.js';
import { stationHTML } from '../../src/ui/station.js';
import { tnum } from '../../src/fetch.js';

const T = tnum;
const file = async (u) => { const f = path.join(ROOT, decodeURI(u)); return fs.existsSync(f) ? { ok: true, text: async () => fs.readFileSync(f, 'utf8') } : { ok: false, status: 404 }; };

describe('観測点の実測', () => {
  it('かぐらは三俣、川場は武尊高原。他のスキー場には出さない', () => {
    expect(cardStation('kagura').name).toBe('三俣');
    expect(cardStation('kawaba').name).toBe('武尊高原');
    expect(cardStation('maiko')).toBeNull();
  });
  it('三俣 12/26 16時：50cm、24時間で +50、−4.5℃。今より先の値は使わない', async () => {
    const st = cardStation('kagura'), rows = await loadStation(file, st, T('2026-12-26T16:00'));
    const s = summarizeStation(rows, T('2026-12-26T16:00'));
    expect([s.depth, s.inc24, s.temp, s.ageH]).toEqual([50, 50, -4.5, 0]);
    expect(stationHTML(st, s)).toContain('633m・12/26 16時の値');
    expect(summarizeStation(rows, T('2026-12-14T00:00'))).toBeNull();
    expect(stationHTML(st, null)).toBe('');
  });
  it('欠測は 0 にしない。24時間前が無ければ増加は —、古い値には印を付ける', () => {
    const rows = parseStation('time,depth_cm,temp_c,prcp_mm,wind_dir,wind_ms,source\n2026-12-26T09:00,12,,,,,x\n2026-12-26T10:00,,-3,,,,x\n');
    const s = summarizeStation(rows, T('2026-12-28T00:00'));
    expect([s.depth, s.inc24, s.temp]).toEqual([12, null, -3]);
    const h = stationHTML(cardStation('kagura'), s);
    expect(h).toContain('古い値'); expect(h).toContain('（気温は 12/26 10時）'); expect(h).toContain('—');
  });
  it('月初めは先月の記録も読む。どれも読めなければ例外', async () => {
    const urls = [];
    await expect(loadStation(async (u) => { urls.push(decodeURI(u)); return { ok: false }; }, cardStation('kagura'), T('2027-01-02T09:00'))).rejects.toThrow();
    expect(urls.map((u) => u.slice(-11))).toEqual(['2027-01.csv', '2026-12.csv']);
  });
});
