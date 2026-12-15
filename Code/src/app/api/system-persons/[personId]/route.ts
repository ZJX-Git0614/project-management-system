import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { ok, notFound } from "@/lib/api-utils"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"

// DELETE /api/system-persons/[personId]
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ personId: string }> }
) {
  const { personId } = await params
  const user = await requirePermission(req, "role-config:edit")
  if (isAuthFailure(user)) return user

  const person = await prisma.systemPerson.findUnique({
    where: { id: personId },
  })
  if (!person) return notFound("系统人员")

  await prisma.systemPerson.delete({ where: { id: personId } })

  return ok({ message: "系统人员已删除" })
}
