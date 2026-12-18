// /now/ 周更页的数据装载（v3.56）。
// 只读本地数据，不联网、不写文件；落盘由 build-pages.mjs 调（assets/data/now.json），
// verify.mjs 用同一个函数重算逐一比对——改了数据不重建会红。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildNowCore } from './now-core.mjs';

export function loadNowData(root, { today } = {}) {
  const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
  const guides = read('content/guides.json').guides || [];
  const deals = read('assets/data/deals.json');
  const resources = read('resources.json');
  const changelog = read('changelog.json');
  return { version: 1, ...buildNowCore({ guides, deals, resources, changelog, today }) };
}
