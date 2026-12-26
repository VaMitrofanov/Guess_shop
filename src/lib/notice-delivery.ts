import "server-only";

import { recordCompletedNotice as record } from "../../bots/shared/notice-delivery";
import { prisma } from "@/lib/prisma";

/** След доставки «заказ выкуплен» — ядро общее с ботами: `bots/shared/notice-delivery.ts`. */
export const recordCompletedNotice = (input: Parameters<typeof record>[1]): Promise<void> => record(prisma as never, input);
