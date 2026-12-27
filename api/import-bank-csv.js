import { handleImportCsv } from '../lib/import-csv-handler.js';

export default async function handler(req, res, ctx) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // 既存銀行CSVリクエスト（rows が無い / legacy 形式）との互換分岐
  const body = req.body || {};
  if (!body.importType && Array.isArray(body.transactions)) {
    req.body = {
      importType: 'bank_csv',
      batchId: body.batchId || `bank_${Date.now()}`,
      dryRun: Boolean(body.dryRun),
      rows: body.transactions,
    };
  }

  return handleImportCsv(req, res, ctx);
}
