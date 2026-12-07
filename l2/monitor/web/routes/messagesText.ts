/// <mls fileReference="_102034_/l2/monitor/web/routes/messagesText.ts" enhancement="_blank" />
import { getMessageKey } from '/_102029_/l2/collabLitElement.js';
import type { MessagesLogsCopyLabels } from '/_102034_/l2/monitor/web/routes/messagesLogsState.js';

/** User-facing strings for the Collab Messages log panel. Default language is `en`. */
export interface MessagesPageText {
  startAt: string;
  startAtHelp: string;
  invalidStartAt: string;
  logSource: string;
  apiStandardOutput: string;
  apiErrorOutput: string;
  workerStandardOutput: string;
  workerErrorOutput: string;
  copied: string;
  copyFailed: string;
  processApi: string;
  processWorker: string;
  outputStandard: string;
  outputError: string;
  startAtUtc: string;
  messageContains: string;
  s3Button: string;
  s3Running: string;
  s3Title: string;
  s3Ok: string;
  s3Failed: string;
  s3NotApplicable: string;
  s3StepSkipped: string;
  s3Bucket: string;
  s3Region: string;
  s3Origin: string;
  s3Steps: string;
}

const en: MessagesPageText = {
  startAt: 'Start at (local time)',
  startAtHelp: 'Browser time zone',
  invalidStartAt: 'Enter a valid local date and time.',
  logSource: 'Log source',
  apiStandardOutput: 'API · Standard output',
  apiErrorOutput: 'API · Error output',
  workerStandardOutput: 'Worker · Standard output',
  workerErrorOutput: 'Worker · Error output',
  copied: 'Copied',
  copyFailed: 'Copy failed (clipboard unavailable)',
  processApi: 'API',
  processWorker: 'Worker',
  outputStandard: 'Standard output',
  outputError: 'Error output',
  startAtUtc: 'Start at (UTC)',
  messageContains: 'Message contains',
  s3Button: 'Test S3',
  s3Running: 'testing…',
  s3Title: 'S3 selftest',
  s3Ok: 'S3 works: signed upload, CORS, put, get and delete passed.',
  s3Failed: 'S3 selftest failed.',
  s3NotApplicable: 'Not applicable: this host does not use S3.',
  s3StepSkipped: 'did not run',
  s3Bucket: 'bucket',
  s3Region: 'region',
  s3Origin: 'origin tested',
  s3Steps: 'Steps',
};

const ptBR: MessagesPageText = {
  startAt: 'Início (hora local)',
  startAtHelp: 'Fuso horário do navegador',
  invalidStartAt: 'Informe uma data e hora locais válidas.',
  logSource: 'Origem do log',
  apiStandardOutput: 'API · Saída padrão',
  apiErrorOutput: 'API · Saída de erro',
  workerStandardOutput: 'Worker · Saída padrão',
  workerErrorOutput: 'Worker · Saída de erro',
  copied: 'Copiado',
  copyFailed: 'Falha ao copiar (área de transferência indisponível)',
  processApi: 'API',
  processWorker: 'Worker',
  outputStandard: 'Saída padrão',
  outputError: 'Saída de erro',
  startAtUtc: 'Início (UTC)',
  messageContains: 'Mensagem contém',
  s3Button: 'Testar S3',
  s3Running: 'testando…',
  s3Title: 'Autoteste do S3',
  s3Ok: 'O S3 funciona: assinatura, CORS, envio, leitura e apagamento passaram.',
  s3Failed: 'O autoteste do S3 falhou.',
  s3NotApplicable: 'Não se aplica: este host não usa o S3.',
  s3StepSkipped: 'não rodou',
  s3Bucket: 'bucket',
  s3Region: 'região',
  s3Origin: 'origem testada',
  s3Steps: 'Passos',
};

const catalog: Record<string, MessagesPageText> = { en, pt: ptBR };

export function messagesPageText(): MessagesPageText {
  const key = getMessageKey(catalog);
  return catalog[key] ?? en;
}

export function messagesPageCopyLabels(text: MessagesPageText): MessagesLogsCopyLabels {
  return {
    processApi: text.processApi,
    processWorker: text.processWorker,
    outputStandard: text.outputStandard,
    outputError: text.outputError,
    startAtLocal: text.startAt,
    startAtUtc: text.startAtUtc,
    messageContains: text.messageContains,
  };
}
