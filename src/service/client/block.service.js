import { BLOCK_REPOSITORY } from "../../repository/block.repository.js";
import { USER_REPOSITORY } from "../../repository/user.repository.js";
import { emitBlockUser, emitUnblockUser } from "../../sockets/emitters/block.emitter.js";

const onBlock = async ({ currentUserId, UserBlockedId }) => {
    if (!currentUserId || !UserBlockedId) return;
    if (currentUserId === UserBlockedId) throw new Error("You can't block yourself.");

    const [user, blockItem] = await Promise.all([
        USER_REPOSITORY.findById(UserBlockedId),
        BLOCK_REPOSITORY.findByBlock(currentUserId, UserBlockedId)
    ])

    if (!user) throw new Error('User Not Found');

    if (blockItem && blockItem.status === 'blocked') throw new Error('You have blocked this person.');

    const dataCreated = {
        blockerId: currentUserId,
        blockedId: UserBlockedId,
        status: 'blocked',
        blockedAt: new Date(),
        unblockedAt: null,
        createdAt: new Date(),
    };

    if (blockItem && blockItem.status === 'unblocked') {
        await BLOCK_REPOSITORY.updateOne({ filter: { blockerId: currentUserId, blockedId: UserBlockedId }, data: dataCreated });
    } else {
        await BLOCK_REPOSITORY.createOne(dataCreated);
    }

    emitBlockUser(UserBlockedId, {
        userId: currentUserId,
        isBlockedMe: true,
    });

    emitBlockUser(currentUserId, {
        userId: UserBlockedId,
        isBlockedByMe: true,
    });

    return {
        userId: UserBlockedId,
        isBlockedByMe: true,
    };
};

const onUnblock = async ({ currentUserId, UserBlockedId }) => {
    if (!currentUserId || !UserBlockedId) return;
    if (currentUserId === UserBlockedId) throw new Error("You can't unblock yourself.");

    const [user, blockItem] = await Promise.all([
        USER_REPOSITORY.findById(UserBlockedId),
        BLOCK_REPOSITORY.findByBlock(currentUserId, UserBlockedId)
    ]);

    if (!user) throw new Error('User Not Found');
    if (!blockItem) throw new Error('You have not blocked this person.');

    const dataUpdated = {
        blockerId: currentUserId,
        blockedId: UserBlockedId,
        status: 'unblocked',
        unblockedAt: new Date(),
    };

    await BLOCK_REPOSITORY.updateOne({ filter: { blockerId: currentUserId, blockedId: UserBlockedId }, data: dataUpdated });

    emitUnblockUser(UserBlockedId, {
        userId: currentUserId,
        isBlockedMe: false,
    });

    emitUnblockUser(currentUserId, {
        userId: UserBlockedId,
        isBlockedByMe: false,
    });

    return {
        userId: UserBlockedId,
        isBlockedByMe: false,
    };
};

const onGetListBlockUser = async ({ currentUserId }) => {
    if (!currentUserId) return;
    return await BLOCK_REPOSITORY.findMany({ blockerId: currentUserId });
};

export const BLOCK_SERVICE = {
    onBlock,
    onUnblock,
    onGetListBlockUser
}   