import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { InferSelectModel } from 'drizzle-orm';
import { encodeKeysetCursor } from '@/common/pagination/cursor-pagination.dto';
import type { chatMembers, chatMessages } from '@/database/schema';
import type { OffPlatformScanner } from '@/modules/safety/off-platform-scanner.service';
import type { ChatRepository } from './chat.repository';
import { ChatService } from './chat.service';
import { ChatMessageQueryDto, ChatQueryDto } from './dtos/chat-query.dto';

type ChatMember = InferSelectModel<typeof chatMembers>;
type ChatMessage = InferSelectModel<typeof chatMessages>;

const roomId = '11111111-1111-4111-8111-111111111111';
const memberId = '22222222-2222-4222-8222-222222222222';
const messageId = '33333333-3333-4333-8333-333333333333';

function message(): ChatMessage {
  return {
    id: messageId,
    chatRoomId: roomId,
    senderUserId: memberId,
    message: 'Hello',
    createdAt: new Date('2026-08-15T00:00:00Z'),
  };
}

function membership(): ChatMember {
  return {
    chatRoomId: roomId,
    memberUserId: memberId,
    lastReadAt: null,
    mutedAt: null,
    createdAt: new Date('2026-08-15T00:00:00Z'),
  };
}

describe('ChatService', () => {
  let service: ChatService;
  let repository: jest.Mocked<
    Pick<
      ChatRepository,
      | 'findMembership'
      | 'findRoomsForMember'
      | 'countRoomsForMember'
      | 'findMessages'
      | 'createMessageForMember'
      | 'markReadThroughMessage'
      | 'setMutedForMember'
      | 'findRoomForMember'
    >
  >;

  const scan = jest.fn();

  beforeEach(() => {
    scan.mockReset();
    repository = {
      findMembership: jest.fn(),
      findRoomsForMember: jest.fn(),
      countRoomsForMember: jest.fn(),
      findMessages: jest.fn(),
      createMessageForMember: jest.fn(),
      markReadThroughMessage: jest.fn(),
      setMutedForMember: jest.fn(),
      findRoomForMember: jest.fn(),
    };
    service = new ChatService(
      repository as unknown as ChatRepository,
      { scan } as unknown as OffPlatformScanner,
    );
  });

  it('returns only the current member rooms with unread counts', async () => {
    const query = new ChatQueryDto();
    repository.findRoomsForMember.mockResolvedValue([
      {
        id: roomId,
        isAnonymous: false,
        lastReadAt: null,
        isMuted: true,
        unreadCount: 2,
        createdAt: new Date('2026-08-15T00:00:00Z'),
      },
    ]);
    repository.countRoomsForMember.mockResolvedValue(1);

    await expect(service.findRooms(memberId, query)).resolves.toEqual({
      items: [
        expect.objectContaining({ id: roomId, unreadCount: 2, isMuted: true }),
      ],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
  });

  it('names the other member of each room, and nobody in an anonymous room', async () => {
    const counterpart = {
      id: '55555555-5555-4555-8555-555555555555',
      displayName: 'Kanya P.',
      image: 'https://example.test/kanya.jpg',
    };
    const room = {
      id: roomId,
      isAnonymous: false,
      lastReadAt: null,
      isMuted: false,
      unreadCount: 0,
      createdAt: new Date('2026-08-15T00:00:00Z'),
      counterpart,
    };
    repository.findRoomsForMember.mockResolvedValue([
      room,
      {
        ...room,
        id: '66666666-6666-4666-8666-666666666666',
        isAnonymous: true,
      },
      {
        ...room,
        id: '77777777-7777-4777-8777-777777777777',
        counterpart: null,
      },
    ]);
    repository.countRoomsForMember.mockResolvedValue(3);

    const { items } = await service.findRooms(memberId, new ChatQueryDto());

    expect(items.map((item) => item.counterpart)).toEqual([
      counterpart,
      null,
      null,
    ]);
  });

  it('returns deterministic cursor-paginated room history to a member', async () => {
    const cursorMessage = message();
    const query = Object.assign(new ChatMessageQueryDto(), {
      cursor: encodeKeysetCursor(cursorMessage),
      limit: 1,
    });
    repository.findMembership.mockResolvedValue(membership());
    repository.findMessages.mockResolvedValue([
      message(),
      { ...message(), id: '44444444-4444-4444-8444-444444444444' },
    ]);

    const result = await service.findMessages(memberId, roomId, query);

    expect(repository.findMessages).toHaveBeenCalledWith(roomId, 2, {
      createdAt: cursorMessage.createdAt,
      id: cursorMessage.id,
    });
    expect(result.items[0]).toEqual(expect.objectContaining({ id: messageId }));
    expect(result).toEqual(
      expect.objectContaining({ limit: 1, hasMore: true }),
    );
    expect(result.nextCursor).toBeTruthy();
  });

  it('rejects an invalid message cursor before querying history', async () => {
    repository.findMembership.mockResolvedValue(membership());
    const query = Object.assign(new ChatMessageQueryDto(), {
      cursor: 'invalid',
    });

    await expect(service.findMessages(memberId, roomId, query)).rejects.toThrow(
      BadRequestException,
    );
    expect(repository.findMessages).not.toHaveBeenCalled();
  });

  it('hides a room probe from a non-member behind not found', async () => {
    repository.findMembership.mockResolvedValue(undefined);

    await expect(
      service.findMessages(memberId, roomId, new ChatMessageQueryDto()),
    ).rejects.toThrow(NotFoundException);
    expect(repository.findMessages).not.toHaveBeenCalled();
  });

  it('persists a member message and rejects a non-member atomically', async () => {
    repository.createMessageForMember.mockResolvedValueOnce(message());
    await expect(
      service.sendMessage(memberId, roomId, 'Hello'),
    ).resolves.toEqual(expect.objectContaining({ id: messageId }));

    repository.createMessageForMember.mockResolvedValueOnce(undefined);
    await expect(
      service.sendMessage(memberId, roomId, 'No access'),
    ).rejects.toThrow(NotFoundException);
  });

  it('scans a saved message without waiting for the scan', async () => {
    scan.mockReturnValue(new Promise<void>(() => undefined));
    repository.createMessageForMember.mockResolvedValueOnce(message());

    await expect(
      service.sendMessage(memberId, roomId, 'Hello'),
    ).resolves.toEqual(expect.objectContaining({ id: messageId }));
    expect(scan).toHaveBeenCalledWith(messageId, 'Hello');
  });

  it('scans nothing when the message was not saved', async () => {
    repository.createMessageForMember.mockResolvedValueOnce(undefined);

    await expect(
      service.sendMessage(memberId, roomId, '089-123-4567'),
    ).rejects.toThrow(NotFoundException);
    expect(scan).not.toHaveBeenCalled();
  });

  it('marks through a room message and rejects an unknown message', async () => {
    repository.findMembership.mockResolvedValue(membership());
    repository.markReadThroughMessage.mockResolvedValueOnce({
      chatRoomId: roomId,
      memberUserId: memberId,
      messageId,
      lastReadAt: message().createdAt,
    });

    await expect(
      service.markRead(memberId, roomId, messageId),
    ).resolves.toEqual(expect.objectContaining({ messageId }));

    repository.markReadThroughMessage.mockResolvedValueOnce(undefined);
    await expect(service.markRead(memberId, roomId, messageId)).rejects.toThrow(
      NotFoundException,
    );
  });

  describe('setMuted', () => {
    const mutedRoom = {
      id: roomId,
      isAnonymous: false,
      lastReadAt: null,
      isMuted: true,
      unreadCount: 3,
      createdAt: new Date('2026-08-15T00:00:00Z'),
      counterpart: null,
      lastMessage: null,
    };

    it('mutes the room for the member and answers it as the room list shows it', async () => {
      repository.setMutedForMember.mockResolvedValue(true);
      repository.findRoomForMember.mockResolvedValue(mutedRoom);

      await expect(service.setMuted(memberId, roomId, true)).resolves.toEqual({
        id: roomId,
        isAnonymous: false,
        lastReadAt: null,
        isMuted: true,
        unreadCount: 3,
        createdAt: mutedRoom.createdAt,
        counterpart: null,
        lastMessage: null,
      });
      expect(repository.setMutedForMember).toHaveBeenCalledWith(
        roomId,
        memberId,
        true,
      );
      expect(repository.findRoomForMember).toHaveBeenCalledWith(
        memberId,
        roomId,
      );
    });

    it('passes an unmute through and reads the room back', async () => {
      repository.setMutedForMember.mockResolvedValue(true);
      repository.findRoomForMember.mockResolvedValue({
        ...mutedRoom,
        isMuted: false,
      });

      const room = await service.setMuted(memberId, roomId, false);

      expect(room.isMuted).toBe(false);
      expect(repository.setMutedForMember).toHaveBeenCalledWith(
        roomId,
        memberId,
        false,
      );
    });

    it('hides the room from a non-member behind not found, without reading it', async () => {
      repository.setMutedForMember.mockResolvedValue(false);

      await expect(service.setMuted(memberId, roomId, true)).rejects.toThrow(
        new NotFoundException('Chat room not found'),
      );
      expect(repository.findRoomForMember).not.toHaveBeenCalled();
    });

    it('answers not found if the room is gone by the time it is read back', async () => {
      repository.setMutedForMember.mockResolvedValue(true);
      repository.findRoomForMember.mockResolvedValue(undefined);

      await expect(service.setMuted(memberId, roomId, true)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
