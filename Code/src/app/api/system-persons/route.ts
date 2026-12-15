import { NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { ok, err } from "@/lib/api-utils"
import { isAuthFailure, requirePermission } from "@/lib/server-auth"

// GET /api/system-persons
export async function GET(req: NextRequest) {
  const user = await requirePermission(req, ["role-config:view", "project-members:view", "project-members:create"])
  if (isAuthFailure(user)) return user

  const persons = await prisma.systemPerson.findMany({
    orderBy: { createdAt: "asc" },
  })

  return ok(
    persons.map((p) => ({
      ...p,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    }))
  )
}

// POST /api/system-persons
export async function POST(req: NextRequest) {
  const user = await requirePermission(req, "role-config:edit")
  if (isAuthFailure(user)) return user

  const body = await req.json()
  if (!body.personName) return err("人员姓名不能为空")

  const person = await prisma.systemPerson.create({
    data: {
      personName: body.personName,
    },
  })

  return ok(
    {
      ...person,
      createdAt: person.createdAt.toISOString(),
      updatedAt: person.updatedAt.toISOString(),
    },
    201
  )
}
