import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { OrderSource, OrderStatusV13, Prisma, ReportStatusV13, TaskStatusV13 } from "@prisma/client";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { profileAliases } from "@/server/pet-profile";
import { writePrivate } from "./storage";

const DEMO_ASSET_DIR = path.resolve(process.cwd(), "public", "mobile-v2", "assets", "demo-nainiu");
const POSTCARD_1_REF = "demo-nainiu-postcard-1";
const POSTCARD_2_REF = "demo-nainiu-postcard-2";
const ORDER_REQUEST_ID = "demo-nainiu-completed-order";

const toJson = (value: unknown) => value as Prisma.InputJsonValue;

async function readDemoFile(filename: string) {
  return readFile(path.join(DEMO_ASSET_DIR, filename));
}

async function storeImageWithPreview(filename: string, mimeType = "image/jpeg") {
  const bytes = await readDemoFile(filename);
  const original = await writePrivate(bytes, mimeType);
  const webp = await sharp(bytes).rotate().resize(1200, 1200, { fit: "inside", withoutEnlargement: true }).webp({ quality: 86 }).toBuffer();
  const preview = await writePrivate(webp, "image/webp");
  return { original, preview };
}

export type SeedNainiuOptions = {
  slug?: string;
  reuseExistingPet?: boolean;
  createCompletedOrder?: boolean;
};

/**
 * 为指定用户幂等注入演示猫「奶牛」的完整档案、实拍原图、照护明信片、名场面贴纸、真实原声与星海时光馆资产。
 * 注意：仅按需创建 COMPLETED 已完成订单，严禁创建任何进行中订单，确保可立即演示开启「星海时光馆」。
 */
export async function seedNainiuDemoForUser(userId: string, options: SeedNainiuOptions = {}) {
  const reuseExistingPet = options.reuseExistingPet ?? false;
  const createCompletedOrder = options.createCompletedOrder ?? true;
  const targetSlug = options.slug?.trim();

  // 1. 定位或创建宠物「奶牛」
  let pet = targetSlug
    ? await prisma.pet.findUnique({ where: { slug: targetSlug } })
    : await prisma.pet.findFirst({ where: { ownerId: userId }, orderBy: { createdAt: "asc" } });

  if (pet && !reuseExistingPet && pet.ownerId === userId) {
    return { pet, created: false as const, populated: false as const };
  }
  if (pet && pet.ownerId !== userId) {
    pet = null;
  }

  const petProfile = {
    breed: "银渐层",
    color: "银白虎斑",
    personality: "慢热、爱蹭手，喜欢在纸箱旁悄悄观察人类",
    diet: "早晚各一次，每次定量 40g 干粮，禁喂生食和零食",
    taboos: "绝对不喂陌生零食和牛奶，不要强行抱起",
    careNotes: "进门穿鞋套、先给它五分钟适应时间，换温水并清理猫砂",
    healthSummary: "已完成常规免疫与驱虫，精神状态良好",
    bio: "慢热爱蹭手的小猫，喜欢在纸箱旁暗中观察",
  };

  let created = false;
  if (!pet) {
    const slug = targetSlug || `nainiu-${randomBytes(4).toString("hex")}`;
    pet = await prisma.pet.create({
      data: {
        ownerId: userId,
        slug,
        name: "奶牛",
        species: "猫",
        birthApprox: "2022",
        profile: toJson(profileAliases(petProfile)),
        publicPrefs: toJson({ isPublic: true, showAvatar: true, showBio: true, showBirthApprox: false }),
      },
    });
    created = true;
  } else {
    pet = await prisma.pet.update({
      where: { id: pet.id },
      data: {
        name: "奶牛",
        species: "猫",
        birthApprox: "2022",
        profile: toJson(profileAliases(petProfile)),
      },
    });
  }

  // 2. 补充基础喂养记录与提醒（幂等）
  const existingEntry = await prisma.careEntry.findFirst({ where: { petId: pet.id, sourceRefId: "demo-nainiu-diet" } });
  if (!existingEntry) {
    await prisma.careEntry.create({
      data: {
        petId: pet.id,
        type: "diet",
        value: "早晚各一次 40g 干粮",
        note: "按主人确认的定量喂食，禁喂零食",
        occurredAt: new Date(),
        createdBy: userId,
        reviewStatus: "CONFIRMED",
        source: "MANUAL",
        sourceRefId: "demo-nainiu-diet",
      },
    });
  }

  const existingReminder = await prisma.reminder.findFirst({ where: { petId: pet.id } });
  if (!existingReminder) {
    await prisma.reminder.create({
      data: {
        petId: pet.id,
        title: "晚间定量喂干粮 40g + 换温水",
        dueAt: new Date(Date.now() + 6 * 3600 * 1000),
        status: "pending",
      },
    });
  }

  // 3. 初始化或读取 PetPocketTwin，并确认是否已经完成过完整演示数据注入
  const twin = await prisma.petPocketTwin.upsert({
    where: { petId: pet.id },
    create: {
      petId: pet.id,
      mode: "POCKET",
      appearancePrompt: "圆脸银白虎斑猫，琥珀圆眼与粉鼻头，耳尖带浅灰斑纹，慢热爱蹭手",
    },
    update: {
      appearancePrompt: "圆脸银白虎斑猫，琥珀圆眼与粉鼻头，耳尖带浅灰斑纹，慢热爱蹭手",
    },
  });

  const existingCards = await prisma.petCarePostcard.findMany({
    where: { twinId: twin.id, sourceRefId: { in: [POSTCARD_1_REF, POSTCARD_2_REF] } },
    select: { sourceRefId: true },
  });
  if (existingCards.length >= 2) {
    return { pet, created, populated: false as const };
  }

  // 4. 在私有存储写入全部图片、贴纸与 WAV 音频（在事务外准备文件，减少长事务锁表）
  const [
    realEat,
    realBox,
    realDesk,
    pocketArt,
    pocketHappyArt,
    keepsakeArt,
    stickerEatBytes,
    stickerBoxBytes,
    stickerKneadBytes,
    stickerLampBytes,
    purrWavBytes,
    meowWavBytes,
  ] = await Promise.all([
    storeImageWithPreview("nainiu-real-eat.jpg"),
    storeImageWithPreview("nainiu-real-box.jpg"),
    storeImageWithPreview("nainiu-real-desk.jpg"),
    storeImageWithPreview("nainiu-pocket-idle.jpg"),
    storeImageWithPreview("nainiu-pocket-happy.jpg"),
    storeImageWithPreview("nainiu-keepsake-window.jpg"),
    readDemoFile("sticker-eat-tilt.png"),
    readDemoFile("sticker-peek-box.png"),
    readDemoFile("sticker-knead.png"),
    readDemoFile("sticker-night-lamp.png"),
    readDemoFile("voice-purr.wav"),
    readDemoFile("voice-meow.wav"),
  ]);

  const [
    stickerEatFile,
    stickerBoxFile,
    stickerKneadFile,
    stickerLampFile,
    purrAudioFile,
    meowAudioFile,
  ] = await Promise.all([
    writePrivate(stickerEatBytes, "image/png"),
    writePrivate(stickerBoxBytes, "image/png"),
    writePrivate(stickerKneadBytes, "image/png"),
    writePrivate(stickerLampBytes, "image/png"),
    writePrivate(purrWavBytes, "audio/wav"),
    writePrivate(meowWavBytes, "audio/wav"),
  ]);

  // 5. 若允许且库中有已审批服务方，先构造 1 笔 COMPLETED 已完成照护订单
  let completedOrderId: string | undefined;
  let completedEvidenceId: string | undefined;
  if (createCompletedOrder) {
    const existingOrder = await prisma.order.findFirst({
      where: { ownerId: userId, petId: pet.id, requestId: ORDER_REQUEST_ID },
      select: { id: true, evidencesV13: { select: { id: true }, take: 1 } },
    });
    if (existingOrder) {
      completedOrderId = existingOrder.id;
      completedEvidenceId = existingOrder.evidencesV13[0]?.id;
    } else {
      const provider = await prisma.providerProfile.findFirst({
        where: { status: "approved", isListed: true, userId: { not: null } },
        orderBy: [{ isExample: "desc" }, { createdAt: "asc" }],
      });
      if (provider?.userId) {
        const orderStart = new Date(Date.now() - 26 * 3600 * 1000);
        const orderEnd = new Date(Date.now() - 25 * 3600 * 1000);
        const contractTasks = [
          { code: "FEED", title: "喂食", instruction: "按档案定量喂 40g 干粮，禁喂零食", requiredEvidence: ["SINGLE"], verificationQuestions: [] },
          { code: "OBSERVE", title: "陪伴观察", instruction: "进门穿鞋套先安静适应 5 分钟，观察进食与饮水状态", requiredEvidence: [], verificationQuestions: [] },
        ];
        const order = await prisma.order.create({
          data: {
            source: OrderSource.PLATFORM_MATCHED,
            requestId: ORDER_REQUEST_ID,
            ownerId: userId,
            petId: pet.id,
            providerId: provider.id,
            sitterId: provider.userId,
            serviceType: "CAT_HOME_VISIT",
            status: OrderStatusV13.COMPLETED,
            requestRaw: "奶牛上门喂养照护（40g 干粮 + 换温水 + 观察记录）",
            requestParsed: toJson({
              known: {
                serviceType: "CAT_HOME_VISIT",
                petId: pet.id,
                preferredStart: orderStart.toISOString(),
                preferredEnd: orderEnd.toISOString(),
                district: "海淀区",
                budgetCents: 4500,
              },
            }),
            district: "海淀区",
            addressRef: "demo-nainiu-address",
            priceCents: 4500,
            pricingSnapshot: toJson({ quoteCents: 4500, distanceM: 900 }),
            ownerConfirmedAt: new Date(orderStart.getTime() - 3600 * 1000),
            providerConfirmedAt: new Date(orderStart.getTime() - 1800 * 1000),
            sourceLockedAt: new Date(orderStart.getTime() - 3600 * 1000),
          },
        });
        await prisma.careContractV13.create({
          data: {
            orderId: order.id,
            version: 1,
            content: toJson({ schemaVersion: "1.3", summary: "奶牛定量喂食与安静陪伴照护方案", tasks: contractTasks }),
            requiredEvidence: toJson(contractTasks.map((t) => t.requiredEvidence)),
            verificationQuestions: toJson([]),
            contractHash: createHash("sha256").update(order.id).digest("hex"),
            approvalStatus: "ACTIVE",
            approvedByOwnerAt: new Date(orderStart.getTime() - 3600 * 1000),
            acceptedByProviderAt: new Date(orderStart.getTime() - 1800 * 1000),
          },
        });
        const visit = await prisma.visitV13.create({
          data: {
            orderId: order.id,
            sitterId: provider.userId,
            plannedStart: orderStart,
            plannedEnd: orderEnd,
            checkinState: "LOCATION_PLAUSIBLE",
            checkoutState: "LOCATION_PLAUSIBLE",
            checkinAt: orderStart,
            checkoutAt: orderEnd,
          },
        });
        const feedTask = await prisma.taskV13.create({
          data: {
            orderId: order.id,
            visitId: visit.id,
            contractVersion: 1,
            sequenceNo: 0,
            code: "FEED",
            subjectKey: pet.id,
            subjectName: pet.name,
            title: "喂食",
            instruction: "按档案定量喂 40g 干粮，禁喂零食",
            requiredEvidence: toJson(["SINGLE"]),
            verificationQuestions: toJson([]),
            status: TaskStatusV13.SUBMITTED,
            fulfillmentState: "EVIDENCE_SUPPORTED",
            submittedAt: orderEnd,
            submission: toJson({ amountG: 40, waterRefilled: true }),
          },
        });
        const observeTask = await prisma.taskV13.create({
          data: {
            orderId: order.id,
            visitId: visit.id,
            contractVersion: 1,
            sequenceNo: 1,
            code: "OBSERVE",
            subjectKey: pet.id,
            subjectName: pet.name,
            title: "陪伴观察",
            instruction: "进门穿鞋套先安静适应 5 分钟，观察进食与饮水状态",
            requiredEvidence: toJson([]),
            verificationQuestions: toJson([]),
            status: TaskStatusV13.SUBMITTED,
            fulfillmentState: "EVIDENCE_SUPPORTED",
            submittedAt: orderEnd,
            submission: toJson({ observation: "奶牛先在纸箱旁观察五分钟，随后主动走近歪头干饭 40g，饮水正常。" }),
          },
        });
        const evidence = await prisma.evidenceV13.create({
          data: {
            orderId: order.id,
            visitId: visit.id,
            taskId: feedTask.id,
            uploaderId: provider.userId,
            idempotencyKey: `demo-nainiu-evidence-${order.id}`,
            sourceState: "CAPTURE_FLOW_BOUND",
            evidenceRole: "SINGLE",
            originalObjectKey: realEat.original.storageKey,
            previewObjectKey: realEat.preview.storageKey,
            sha256: realEat.original.sha256,
            byteLength: realEat.original.byteLength,
          },
        });
        await prisma.reportV13.create({
          data: {
            orderId: order.id,
            contractVersion: 1,
            status: ReportStatusV13.ACCEPTED,
            acceptedBy: userId,
            acceptedAt: orderEnd,
            snapshot: toJson({
              orderId: order.id,
              contractVersion: 1,
              state: "ACCEPTED",
              generatedAt: orderEnd.toISOString(),
              items: [
                { taskId: feedTask.id, evidenceIds: [evidence.id], verificationIds: [], issueIds: [], fulfillmentState: "EVIDENCE_SUPPORTED" },
                { taskId: observeTask.id, evidenceIds: [], verificationIds: [], issueIds: [], fulfillmentState: "EVIDENCE_SUPPORTED" },
              ],
            }),
          },
        });
        completedOrderId = order.id;
        completedEvidenceId = evidence.id;
      }
    }
  }

  // 6. 在事务中原子写入全部资产、贴纸、原声与明信片
  await prisma.$transaction(async (tx) => {
    const eatAsset = await tx.petPocketAsset.create({
      data: {
        ...realEat.original,
        twinId: twin.id,
        kind: "IMAGE",
        label: "歪头干饭照护实拍",
        sourceType: "SERVICE_EVIDENCE",
        sourceRefId: completedEvidenceId ?? "demo-nainiu-real-eat",
        sourceOrderId: completedOrderId,
        sourceEvidenceIds: completedEvidenceId ? [completedEvidenceId] : [],
        metadata: toJson({
          previewStorageKey: realEat.preview.storageKey,
          previewMimeType: "image/webp",
          observedTraits: ["圆脸银白虎斑", "专注看碗里的 40g 干粮", "前爪微收"],
          appearanceMode: "real",
        }),
      },
    });

    const boxAsset = await tx.petPocketAsset.create({
      data: {
        ...realBox.original,
        twinId: twin.id,
        kind: "IMAGE",
        label: "纸箱暗中观察实拍",
        sourceType: "SERVICE_EVIDENCE",
        sourceRefId: "demo-nainiu-real-box",
        metadata: toJson({
          previewStorageKey: realBox.preview.storageKey,
          previewMimeType: "image/webp",
          observedTraits: ["耳尖浅灰纹", "躲在牛皮纸箱后探头观察", "琥珀圆眼"],
          appearanceMode: "real",
        }),
      },
    });

    await tx.petPocketAsset.create({
      data: {
        ...realDesk.original,
        twinId: twin.id,
        kind: "IMAGE",
        label: "书桌正脸多角度实拍",
        sourceType: "OWNER_UPLOAD",
        sourceRefId: "demo-nainiu-real-desk",
        metadata: toJson({
          previewStorageKey: realDesk.preview.storageKey,
          previewMimeType: "image/webp",
          observedTraits: ["正脸对称特征", "粉色小鼻头", "白手套前爪"],
          appearanceMode: "real",
        }),
      },
    });

    const pocketIdleAsset = await tx.petPocketAsset.create({
      data: {
        ...pocketArt.original,
        twinId: twin.id,
        kind: "IMAGE",
        label: "暖色书桌陪伴手账形象",
        sourceType: "GENERATED",
        sourceAssetId: boxAsset.id,
        metadata: toJson({
          previewStorageKey: pocketArt.preview.storageKey,
          previewMimeType: "image/webp",
          renderStyle: "POCKET",
          emotion: "calm",
        }),
      },
    });

    const pocketHappyAsset = await tx.petPocketAsset.create({
      data: {
        ...pocketHappyArt.original,
        twinId: twin.id,
        kind: "IMAGE",
        label: "书桌眯眼蹭手手账形象",
        sourceType: "GENERATED",
        sourceAssetId: eatAsset.id,
        metadata: toJson({
          previewStorageKey: pocketHappyArt.preview.storageKey,
          previewMimeType: "image/webp",
          renderStyle: "POCKET",
          emotion: "affectionate",
        }),
      },
    });

    const keepsakeWindowAsset = await tx.petPocketAsset.create({
      data: {
        ...keepsakeArt.original,
        twinId: twin.id,
        kind: "IMAGE",
        label: "星夜窗台小夜灯 1:1 写实形象",
        sourceType: "GENERATED",
        sourceAssetId: boxAsset.id,
        sourceEvidenceIds: completedEvidenceId ? [completedEvidenceId] : [],
        metadata: toJson({
          previewStorageKey: keepsakeArt.preview.storageKey,
          previewMimeType: "image/webp",
          renderStyle: "KEEPSAKE",
          emotion: "calm",
        }),
      },
    });

    const stickerEatAsset = await tx.petPocketAsset.create({
      data: {
        ...stickerEatFile,
        twinId: twin.id,
        kind: "STICKER",
        label: "歪头干饭表情贴纸",
        sourceType: "DERIVED",
        sourceAssetId: eatAsset.id,
        sourceOrderId: completedOrderId,
        sourceEvidenceIds: completedEvidenceId ? [completedEvidenceId] : [],
        metadata: toJson({
          renderStyle: "POCKET",
          emotion: "curious",
          stageAssetId: pocketIdleAsset.id,
        }),
      },
    });

    const stickerBoxAsset = await tx.petPocketAsset.create({
      data: {
        ...stickerBoxFile,
        twinId: twin.id,
        kind: "STICKER",
        label: "纸箱暗中观察贴纸",
        sourceType: "DERIVED",
        sourceAssetId: boxAsset.id,
        metadata: toJson({
          renderStyle: "POCKET",
          emotion: "shy",
          stageAssetId: pocketIdleAsset.id,
        }),
      },
    });

    const stickerKneadAsset = await tx.petPocketAsset.create({
      data: {
        ...stickerKneadFile,
        twinId: twin.id,
        kind: "STICKER",
        label: "慢热蹭手踩奶贴纸",
        sourceType: "GENERATED",
        sourceAssetId: eatAsset.id,
        metadata: toJson({
          renderStyle: "POCKET",
          emotion: "affectionate",
          stageAssetId: pocketHappyAsset.id,
        }),
      },
    });

    const stickerLampAsset = await tx.petPocketAsset.create({
      data: {
        ...stickerLampFile,
        twinId: twin.id,
        kind: "STICKER",
        label: "星夜窗台守望贴纸",
        sourceType: "GENERATED",
        sourceAssetId: boxAsset.id,
        metadata: toJson({
          renderStyle: "KEEPSAKE",
          emotion: "calm",
          stageAssetId: keepsakeWindowAsset.id,
        }),
      },
    });

    const meowAsset = await tx.petPocketAsset.create({
      data: {
        ...meowAudioFile,
        twinId: twin.id,
        kind: "AUDIO",
        label: "催饭小奶音",
        durationMs: 1800,
        sourceType: "DERIVED",
        sourceAssetId: eatAsset.id,
        sourceOrderId: completedOrderId,
        metadata: toJson({ startMs: 0 }),
      },
    });

    const purrAsset = await tx.petPocketAsset.create({
      data: {
        ...purrAudioFile,
        twinId: twin.id,
        kind: "AUDIO",
        label: "满足呼噜声",
        durationMs: 3200,
        sourceType: "DERIVED",
        sourceAssetId: boxAsset.id,
        metadata: toJson({ startMs: 0 }),
      },
    });

    // 明信片 1：UNREAD（P1 展示收到 1 封明信片，点开进入 P2 可试听勾选原声并收入 P3 产生 NEW 徽标）
    const card1 = await tx.petCarePostcard.create({
      data: {
        twinId: twin.id,
        sourceType: completedOrderId ? "SERVICE_ORDER" : "DAILY_NOTE",
        sourceRefId: POSTCARD_1_REF,
        orderId: completedOrderId,
        title: "歪头等饭的五分钟",
        storyText: "今天进门的小姐姐乖乖穿了鞋套，还站在门口等了我五分钟。我从纸箱后悄悄打量她，确认她往碗里倒了整整 40g 干粮又换了温水，就大方歪头把碗舔干净啦！",
        assetIds: [eatAsset.id],
        modelMode: "real",
        modelProvider: "deepseek",
        profileVersion: pet.profileVersion,
        status: "UNREAD",
      },
    });

    await tx.petMomentSticker.create({
      data: {
        twinId: twin.id,
        postcardId: card1.id,
        title: "歪头干饭",
        code: "eat_tilt",
        posterAssetId: stickerEatAsset.id,
        exportAssetId: stickerEatAsset.id,
        sourceAssetIds: [eatAsset.id],
        isAccepted: false,
      },
    });

    await tx.petVoiceClip.create({
      data: {
        twinId: twin.id,
        postcardId: card1.id,
        label: "催饭小奶音",
        moodTag: "curious",
        assetId: meowAsset.id,
        sourceAssetId: eatAsset.id,
        durationMs: 1800,
        startMs: 0,
        isAccepted: false,
      },
    });

    // 明信片 2：COLLECTED（预置 3 张已收藏名场面贴纸与 1 段已确认呼噜声）
    const card2 = await tx.petCarePostcard.create({
      data: {
        twinId: twin.id,
        sourceType: "DAILY_NOTE",
        sourceRefId: POSTCARD_2_REF,
        title: "纸箱后的小侦探",
        storyText: "拆完快递的牛皮纸箱被我正式征用成秘密基地啦～每次先躲在里头露半个脑袋观察人类，熟了以后才会慢热地凑过去蹭蹭手心，发出呼噜呼噜的声音。",
        assetIds: [boxAsset.id],
        modelMode: "real",
        modelProvider: "deepseek",
        profileVersion: pet.profileVersion,
        status: "COLLECTED",
        collectedAt: new Date(Date.now() - 12 * 3600 * 1000),
      },
    });

    const defaultSticker = await tx.petMomentSticker.create({
      data: {
        twinId: twin.id,
        postcardId: card2.id,
        title: "纸箱暗中观察",
        code: "peek_box",
        posterAssetId: stickerBoxAsset.id,
        exportAssetId: stickerBoxAsset.id,
        sourceAssetIds: [boxAsset.id],
        isAccepted: true,
      },
    });

    await tx.petMomentSticker.create({
      data: {
        twinId: twin.id,
        postcardId: card2.id,
        title: "慢热蹭手踩奶",
        code: "knead",
        posterAssetId: stickerKneadAsset.id,
        exportAssetId: stickerKneadAsset.id,
        sourceAssetIds: [eatAsset.id],
        isAccepted: true,
      },
    });

    await tx.petMomentSticker.create({
      data: {
        twinId: twin.id,
        postcardId: card2.id,
        title: "星夜窗台守望",
        code: "night_lamp",
        posterAssetId: stickerLampAsset.id,
        exportAssetId: stickerLampAsset.id,
        sourceAssetIds: [boxAsset.id],
        isAccepted: true,
      },
    });

    await tx.petVoiceClip.create({
      data: {
        twinId: twin.id,
        postcardId: card2.id,
        label: "满足呼噜声",
        moodTag: "purr",
        assetId: purrAsset.id,
        sourceAssetId: boxAsset.id,
        durationMs: 3200,
        startMs: 0,
        isAccepted: true,
        confirmedAt: new Date(Date.now() - 12 * 3600 * 1000),
      },
    });

    await tx.petPocketTwin.update({
      where: { id: twin.id },
      data: { activeStickerId: defaultSticker.id },
    });
  });

  return { pet, created, populated: true as const };
}
