import { Injectable, Logger } from '@nestjs/common';
import { findOffPlatformKinds } from './off-platform-patterns';
import { OffPlatformFlagsRepository } from './off-platform-flags.repository';

/** Puts a saved chat message that shares contact details into the Admin's flag queue. */
@Injectable()
export class OffPlatformScanner {
  private readonly logger = new Logger(OffPlatformScanner.name);

  constructor(private readonly flags: OffPlatformFlagsRepository) {}

  /**
   * One flag per message, naming every kind found. Never throws, so the caller can leave it
   * running: the message is already saved and must reach the room whatever happens here.
   */
  async scan(messageId: string, text: string): Promise<void> {
    try {
      const kinds = findOffPlatformKinds(text);
      if (kinds.length === 0) return;
      await this.flags.create({
        messageId,
        matchedPattern: kinds.join(', '),
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Could not flag message ${messageId}: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }
}
