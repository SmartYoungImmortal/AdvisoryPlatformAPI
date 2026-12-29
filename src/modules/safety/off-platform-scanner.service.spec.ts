import { Logger } from '@nestjs/common';
import type { OffPlatformFlagsRepository } from './off-platform-flags.repository';
import { OffPlatformScanner } from './off-platform-scanner.service';

const messageId = '33333333-3333-4333-8333-333333333333';

describe('OffPlatformScanner', () => {
  const create = jest.fn();
  const scanner = new OffPlatformScanner({
    create,
  } as unknown as OffPlatformFlagsRepository);

  beforeEach(() => create.mockReset());

  it.each([
    ['โทร 089-123-4567', 'phone number'],
    ['LINE: @sarawut.dev', 'line id'],
    ['kanya.law@gmail.com', 'email address'],
    ['กสิกร 123-4-56789-0', 'bank account'],
    ['https://line.me/ti/p/abc', 'outside link'],
    ['089-123-4567, 081-234-5678, a@b.co', 'phone number, email address'],
  ])('writes one flag for %s', async (text, matchedPattern) => {
    await scanner.scan(messageId, text);

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ messageId, matchedPattern });
  });

  it('writes nothing for a clean message', async () => {
    await scanner.scan(messageId, 'เจอกันพรุ่งนี้นะครับ');

    expect(create).not.toHaveBeenCalled();
  });

  it('only warns when the flag cannot be written', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    create.mockRejectedValue(new Error('database away'));

    await expect(
      scanner.scan(messageId, '089-123-4567'),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      `Could not flag message ${messageId}: database away`,
    );
    warn.mockRestore();
  });
});
