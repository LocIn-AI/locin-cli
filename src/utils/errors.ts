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
