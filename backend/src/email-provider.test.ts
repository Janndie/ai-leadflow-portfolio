import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ResendSendError, sendResendTestEmail } from './email-provider.js';

const leadId = '9304aa04-b519-4893-bcb4-daf2eb86977b';

test('sends fixed idempotency key and parses accepted id', async () => {
  let captured: RequestInit | undefined;
  const fakeFetch: typeof fetch = async (_url, init) => {
    captured = init;
    return Response.json({ id: 'test-email-123' });
  };
  const result = await sendResendTestEmail(leadId, 're_fake_key_123', fakeFetch);
  assert.equal(result, 'test-email-123');
  assert.equal(captured?.redirect, 'error');
  assert.equal((captured?.headers as Record<string, string>)['Idempotency-Key'],
    `ai-leadflow-approval-test/${leadId}`);
  assert.deepEqual(JSON.parse(String(captured?.body)), {
    from: 'onboarding@resend.dev', to: ['delivered@resend.dev'],
    subject: 'AI LeadFlow · проверка доставки',
    text: 'Синтетическое письмо для проверки тестовой очереди AI LeadFlow.',
  });
  assert.ok(!String(captured?.body).includes(leadId));
});

test('rejects missing key before network request', async () => {
  await assert.rejects(() => sendResendTestEmail(leadId, ''),
    (error: unknown) => error instanceof ResendSendError && !error.retryable);
});

test('rate limits can be retried', async () => {
  await assert.rejects(() => sendResendTestEmail(leadId, 're_fake_key_123',
    async () => new Response(null, { status: 429 })),
  (error: unknown) => error instanceof ResendSendError && error.retryable);
});

test('idempotency conflicts are permanent unless explicitly concurrent', async () => {
  await assert.rejects(() => sendResendTestEmail(leadId, 're_fake_key_123',
    async () => Response.json({ name: 'invalid_idempotent_request' }, { status: 409 })),
  (error: unknown) => error instanceof ResendSendError && !error.retryable);
  await assert.rejects(() => sendResendTestEmail(leadId, 're_fake_key_123',
    async () => Response.json({ name: 'concurrent_idempotent_requests' }, { status: 409 })),
  (error: unknown) => error instanceof ResendSendError && error.retryable);
});

test('bounds provider JSON and cancels unconsumed bodies', async () => {
  for (const status of [200, 409, 503]) {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(8192)); },
      cancel() { cancelled = true; },
    });
    await assert.rejects(() => sendResendTestEmail(leadId, 're_fake_key_123',
      async () => new Response(body, { status })),
    (error: unknown) => error instanceof ResendSendError &&
      error.errorCode === (status === 200 ? 'RESEND_INVALID_RESPONSE' : `RESEND_HTTP_${status}`));
    assert.equal(cancelled, true);
  }
});
