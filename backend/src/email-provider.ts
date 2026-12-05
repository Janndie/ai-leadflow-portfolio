export class ResendSendError extends Error {
  constructor(public readonly errorCode: string, public readonly retryable: boolean) {
    super(errorCode);
    this.name = 'ResendSendError';
  }
}

const testEmailPayload = {
  from: 'onboarding@resend.dev',
  to: ['delivered@resend.dev'],
  subject: 'AI LeadFlow · проверка доставки',
  text: 'Синтетическое письмо для проверки тестовой очереди AI LeadFlow.',
};

// Success and conflict envelopes contain only small identifiers.
async function readProviderJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(json + decoder.decode());
      bytes += chunk.value.byteLength;
      if (bytes > 16 * 1024) {
        await reader.cancel();
        return null;
      }
      json += decoder.decode(chunk.value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function sendResendTestEmail(
  leadId: string,
  apiKey: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (!apiKey.startsWith('re_') || apiKey.length < 10) {
    throw new ResendSendError('RESEND_KEY_NOT_CONFIGURED', false);
  }

  const response = await fetcher('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `ai-leadflow-approval-test/${leadId}`,
    },
    body: JSON.stringify(testEmailPayload),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });

  if (!response.ok) {
    let errorName = '';
    if (response.status === 409) {
      const body: unknown = await readProviderJson(response);
      if (body && typeof body === 'object' && 'name' in body && typeof body.name === 'string') {
        errorName = body.name;
      }
    } else {
      await response.body?.cancel().catch(() => undefined);
    }
    const retryable = response.status === 429 || response.status >= 500
      || (response.status === 409 && errorName === 'concurrent_idempotent_requests');
    const code = errorName === 'concurrent_idempotent_requests'
      ? 'concurrent_idempotent_requests'
      : `RESEND_HTTP_${response.status}`;
    throw new ResendSendError(code, retryable);
  }

  const result: unknown = await readProviderJson(response);
  if (!result || typeof result !== 'object' || !('id' in result)
      || typeof result.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(result.id)) {
    throw new ResendSendError('RESEND_INVALID_RESPONSE', true);
  }
  return result.id;
}
