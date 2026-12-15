import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";

import { forbidden } from "@/lib/api-utils";
import { ADMIN_ROLE_NAME } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { projectMemberAccountWhere } from "@/lib/project-member-accounts";
import type { AuthenticatedUser } from "@/lib/server-auth";

type ProjectAccessClient = Prisma.TransactionClient | typeof prisma;

export const hasProjectAccess = async (
  user: Pick<AuthenticatedUser, "userId" | "displayName" | "assignedRoleNames">,
  projectId: string,
  db: ProjectAccessClient = prisma,
) => {
  if (user.assignedRoleNames.includes(ADMIN_ROLE_NAME)) return true;
  return Boolean(await db.projectMember.findFirst({
    where: {
      projectId,
      ...projectMemberAccountWhere(user.userId, user.displayName),
    },
    select: { id: true },
  }));
};

export const assertProjectAccess = async (
  user: Pick<AuthenticatedUser, "userId" | "displayName" | "assignedRoleNames">,
  projectId: string,
  db: ProjectAccessClient = prisma,
) => {
  if (!await hasProjectAccess(user, projectId, db)) {
    throw new Error("无权访问该项目");
  }
};

/** 用于 prisma.project.findMany({ where: accessibleProjectWhere(user) }) */
export const accessibleProjectWhere = (
  user: Pick<AuthenticatedUser, "userId" | "displayName" | "assignedRoleNames">,
): Prisma.ProjectWhereInput => {
  if (user.assignedRoleNames.includes(ADMIN_ROLE_NAME)) return {};
  return {
    projectMembers: {
      some: projectMemberAccountWhere(user.userId, user.displayName),
    },
  };
};

/** 路由级项目访问守卫：通过返回 null，无权返回 403 响应。 */
export const requireProjectAccess = async (
  user: Pick<AuthenticatedUser, "userId" | "displayName" | "assignedRoleNames">,
  projectId: string,
  db: ProjectAccessClient = prisma,
): Promise<NextResponse | null> => {
  if (await hasProjectAccess(user, projectId, db)) return null;
  return forbidden();
};
