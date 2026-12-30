import { describe, expect, it } from 'vitest';

describe('no-external-ai guard', () => {
  it('refuses to call the Gemini and Vertex hosts', async () => {
    await expect(
      fetch('https://generativelanguage.googleapis.com/v1beta/models/x:generateContent'),
    ).rejects.toThrow(/Blocked/);
    await expect(fetch('https://us-central1-aiplatform.googleapis.com/v1/x')).rejects.toThrow(
      /Blocked/,
    );
  });

  it('WA-18: refuses to call the Meta Graph API', async () => {
    await expect(fetch('https://graph.facebook.com/v27.0/1/messages')).rejects.toThrow(/Blocked/);
  });
});
