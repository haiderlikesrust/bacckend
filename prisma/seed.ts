import { PrismaClient, BadgeConditionType } from "@prisma/client";

const prisma = new PrismaClient();

const badges: {
  name: string;
  description: string;
  xpReward: number;
  conditionType: BadgeConditionType;
  conditionValue: number;
}[] = [
  {
    name: "First Bite",
    description: "Log your first meal",
    xpReward: 25,
    conditionType: "first_meal",
    conditionValue: 1,
  },
  {
    name: "On Fire",
    description: "7-day logging streak",
    xpReward: 50,
    conditionType: "streak_days",
    conditionValue: 7,
  },
  {
    name: "Protein King",
    description: "Hit protein goal 5 days in a row",
    xpReward: 75,
    conditionType: "protein_streak_days",
    conditionValue: 5,
  },
  {
    name: "Social Butterfly",
    description: "Create 10 feed posts",
    xpReward: 40,
    conditionType: "post_count",
    conditionValue: 10,
  },
  {
    name: "Champion",
    description: "Win your first PvP challenge",
    xpReward: 150,
    conditionType: "pvp_wins",
    conditionValue: 1,
  },
  {
    name: "Clean Plate",
    description: "Hit all macro goals in one day",
    xpReward: 60,
    conditionType: "daily_macros_met",
    conditionValue: 1,
  },
  {
    name: "Community Pillar",
    description: "30 active days in a community",
    xpReward: 100,
    conditionType: "community_active_days",
    conditionValue: 30,
  },
];

async function main() {
  for (const b of badges) {
    await prisma.badge.upsert({
      where: { name: b.name },
      create: b,
      update: {
        description: b.description,
        xpReward: b.xpReward,
        conditionType: b.conditionType,
        conditionValue: b.conditionValue,
      },
    });
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    void prisma.$disconnect();
    process.exit(1);
  });
