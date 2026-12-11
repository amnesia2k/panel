import { BadRequestException } from '@nestjs/common';
import type { ArgumentMetadata } from '@nestjs/common';
import { XssSanitizationPipe } from './xss.pipe';

const bodyMetadata: ArgumentMetadata = { type: 'body' };

describe('XssSanitizationPipe', () => {
  const pipe = new XssSanitizationPipe();

  it('rejects executable markup without mutating input', () => {
    const input = {
      firstName: '<img src=x onerror=alert(1)>',
      email: 'person@example.com',
    };

    expect(() => pipe.transform(input, bodyMetadata)).toThrow(
      BadRequestException,
    );
    expect(input.firstName).toBe('<img src=x onerror=alert(1)>');
  });

  it.each([
    '&#x3c;script&#x3e;alert(1)&#x3c;/script&#x3e;',
    '%3Csvg%20onload%3Dalert(1)%3E',
    'javascript:alert(1)',
    'data:image/svg+xml,<svg onload=alert(1)>',
  ])('detects encoded or active payload %s', (payload) => {
    expect(() =>
      pipe.transform({ companyName: payload }, bodyMetadata),
    ).toThrow(BadRequestException);
  });

  it('does not impose content rules on opaque authentication secrets', () => {
    const input = { newPassword: '<script>ValidPassword123</script>' };
    expect(pipe.transform(input, bodyMetadata)).toBe(input);
  });

  it('rejects prototype-pollution keys at any depth', () => {
    const input = JSON.parse(
      '{"profile":{"__proto__":{"admin":true}}}',
    ) as unknown;
    expect(() => pipe.transform(input, bodyMetadata)).toThrow(
      BadRequestException,
    );
  });

  it('ignores non-request argument sources', () => {
    const value = '<script>alert(1)</script>';
    expect(pipe.transform(value, { type: 'custom' })).toBe(value);
  });
});
