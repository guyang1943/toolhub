// 栏目台账读数（v3.57）：读文件 → buildColumns() → 落盘 assets/data/columns.json / /more/ 页 / verify 重算共用。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildColumns } from './columns.mjs';

export function loadColumns(root, { today } = {}) {
  const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
  return buildColumns({
    def: read('content/columns.json'),
    today,
    guides: read('content/guides.json').guides || [],
    deals: read('assets/data/deals.json'),
    resources: read('resources.json'),
    changelog: read('changelog.json').entries || [],
    picks: read('picks.json'),
    matrix: read('assets/data/ai-matrix.json'),
    topics: read('topics.json'),
    evaluations: read('evaluations.json'),
    workflows: read('workflows/workflows.json'),
  });
}
