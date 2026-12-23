export async function readAiErrorCode(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as {
      error?: { code?: unknown; type?: unknown; status?: unknown };
    };
    const code = data?.error?.code ?? data?.error?.type ?? data?.error?.status;
    return typeof code === 'string' && code.length > 0 ? code : 'http_error';
  } catch {
    return 'http_error';
  }
}

export function logAiFailure(
  feature: 'ask' | 'chat' | 'commentary' | 'summary',
  provider: 'groq' | 'gemini',
  details: { status: number | null; code: string; elapsedMs: number },
): void {
  console.error(
    `[ai:${feature}] provider=${provider} status=${details.status ?? 'none'} code=${details.code} elapsedMs=${Math.round(details.elapsedMs)}`,
  );
}
