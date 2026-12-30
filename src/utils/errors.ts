type AxiosLikeError = {
  message?: string;
  code?: string;
  response?: {
    status?: number;
    statusText?: string;
    data?: unknown;
  };
};

function stringifyUnknown(value: unknown) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function compactParts(parts: Array<string | undefined>) {
  return parts
    .map((part) => (part ?? '').trim())
    .filter((part) => part.length > 0)
    .join(' | ');
}

const MAX_API_MESSAGE_LENGTH = 500;

/** The API's own reason for an error response, safe to print; undefined when it gave none. */
export function apiErrorReason(err: unknown): string | undefined {
  let body = (err as AxiosLikeError)?.response?.data;
  // Export asks for bytes, so its error bodies arrive as bytes too.
  if (body instanceof ArrayBuffer || Buffer.isBuffer(body)) {
    try {
      body = JSON.parse(Buffer.from(body as ArrayBuffer).toString('utf8'));
    } catch {
      return undefined;
    }
  }
  const message = (body as { message?: unknown } | null | undefined)?.message;
  const text = Array.isArray(message) ? message.join('; ') : message;
  if (typeof text !== 'string') return undefined;
  const clean = text
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\blk_[\w-]+/g, 'lk_***')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '***')
    .trim();
  return clean.slice(0, MAX_API_MESSAGE_LENGTH) || undefined;
}

export function toErrorMessage(err: unknown) {
  const axiosLike = err as AxiosLikeError;
  const status = axiosLike?.response?.status;
  const statusText = axiosLike?.response?.statusText;
  const code = axiosLike?.code;

  if (typeof status === 'number') {
    const responseData = axiosLike.response?.data;
    const body =
      responseData == null
        ? ''
        : typeof responseData === 'string'
          ? responseData
          : stringifyUnknown(responseData);

    const detail = compactParts([`HTTP ${status}`, statusText, code, body]);
    if (detail) return detail;
  }

  if (err instanceof Error) {
    const detail = compactParts([err.message, code]);
    if (detail) return detail;
    return 'Unknown runtime error';
  }

  const stringified = stringifyUnknown(err).trim();
  if (stringified) return stringified;
  return 'Unknown error';
}
