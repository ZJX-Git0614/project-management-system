import {
  DeliverableLifecycleStatus,
  DeliverableType,
  DeliveryStage,
  OutsourceMode,
  PrismaClient,
  ProcurementSourceType,
  ProcurementStatus,
} from "@prisma/client";
import { hashSync } from "bcryptjs";
import { seedProjectDocuments } from "./seed-demo-documents";

const prisma = new PrismaClient();
const DEMO_PASSWORD = "Demo123456";

function offsetDate(days: number): Date {
  const now = new Date();
  const base = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  base.setUTCDate(base.getUTCDate() + days);
  return base;
}

function d(days: number): string {
  return offsetDate(days).toISOString().slice(0, 10);
}

async function seedAccountsAndProjects() {
  const admin = await prisma.userAccount.findUnique({ where: { username: "admin" } });
  if (!admin) {
    throw new Error("未找到基础管理员账号 admin，请先运行 prisma/seed.ts");
  }

  const passwordHash = hashSync(DEMO_PASSWORD, 10);
  const userSpecs = [
    { username: "pm_zhang", displayName: "张明", roles: ["项目经理"] },
    { username: "eng_li", displayName: "李工", roles: ["项目成员"] },
    { username: "eng_wang", displayName: "王工", roles: ["项目成员"] },
    { username: "eng_chen", displayName: "陈工", roles: ["项目成员"] },
    { username: "proc_zhao", displayName: "赵芳", roles: ["项目成员"] },
  ] as const;

  const users: Record<string, { id: string; username: string; displayName: string }> = {
    admin: { id: admin.id, username: admin.username, displayName: admin.displayName },
  };

  for (const spec of userSpecs) {
    const account = await prisma.userAccount.upsert({
      where: { username: spec.username },
      update: {
        displayName: spec.displayName,
        enabled: true,
        assignedRoleNames: JSON.stringify(spec.roles),
        passwordHash,
        passwordResetRequired: false,
        passwordUpdatedAt: new Date(),
      },
      create: {
        username: spec.username,
        displayName: spec.displayName,
        enabled: true,
        assignedRoleNames: JSON.stringify(spec.roles),
        passwordHash,
        passwordResetRequired: false,
        passwordUpdatedAt: new Date(),
      },
    });
    users[spec.username] = { id: account.id, username: account.username, displayName: account.displayName };
  }

  for (const personName of ["系统管理员", "张明", "李工", "王工", "陈工", "赵芳"]) {
    await prisma.systemPerson.upsert({
      where: { personName },
      update: {},
      create: { personName },
    });
  }

  const projMain = await prisma.project.upsert({
    where: { id: "demo_proj_f26007" },
    update: {
      code: "F26007",
      name: "某型综合测试保障系统研制项目",
      clientName: "中航工业某研究所",
      amountWan: 680,
      deviceCount: 4,
      repairCycleDays: 15,
      startDate: d(-120),
      expectedEndDate: d(60),
      status: "IN_PROGRESS",
      ganttBaselineVersion: 1,
      ganttBaselineState: "PUBLISHED",
      ganttBaselinePublishedBy: "张明",
    },
    create: {
      id: "demo_proj_f26007",
      code: "F26007",
      name: "某型综合测试保障系统研制项目",
      clientName: "中航工业某研究所",
      amountWan: 680,
      deviceCount: 4,
      repairCycleDays: 15,
      startDate: d(-120),
      expectedEndDate: d(60),
      status: "IN_PROGRESS",
      ganttBaselineVersion: 1,
      ganttBaselineState: "PUBLISHED",
      ganttBaselinePublishedAt: offsetDate(-115),
      ganttBaselinePublishedBy: "张明",
    },
  });

  const projArchive = await prisma.project.upsert({
    where: { id: "demo_proj_f25088" },
    update: {
      code: "F25088",
      name: "历史交付归档演示项目",
      clientName: "航天科工某研究院",
      amountWan: 320,
      deviceCount: 2,
      repairCycleDays: 10,
      startDate: d(-360),
      expectedEndDate: d(-45),
      status: "COMPLETED",
    },
    create: {
      id: "demo_proj_f25088",
      code: "F25088",
      name: "历史交付归档演示项目",
      clientName: "航天科工某研究院",
      amountWan: 320,
      deviceCount: 2,
      repairCycleDays: 10,
      startDate: d(-360),
      expectedEndDate: d(-45),
      status: "COMPLETED",
    },
  });

  const upsertMember = (projectId: string, u: { id: string; displayName: string }, roleName: string) =>
    prisma.projectMember.upsert({
      where: { projectId_accountId: { projectId, accountId: u.id } },
      update: { roleName, personName: u.displayName, capacityHoursPerDay: 8 },
      create: { projectId, accountId: u.id, roleName, personName: u.displayName, capacityHoursPerDay: 8 },
    });

  const membersMain = {
    admin: await upsertMember(projMain.id, users.admin, "管理员"),
    zhang: await upsertMember(projMain.id, users.pm_zhang, "项目经理"),
    li: await upsertMember(projMain.id, users.eng_li, "项目成员"),
    wang: await upsertMember(projMain.id, users.eng_wang, "项目成员"),
    chen: await upsertMember(projMain.id, users.eng_chen, "项目成员"),
  };

  const membersArchive = {
    admin: await upsertMember(projArchive.id, users.admin, "管理员"),
    zhao: await upsertMember(projArchive.id, users.proc_zhao, "项目成员"),
  };

  return { users, projMain, projArchive, membersMain, membersArchive };
}

async function seedBudget(projectId: string) {
  await prisma.projectBudgetSetting.upsert({
    where: { projectId },
    update: { contractAmount: 6800000, profitTargetRate: 22, note: "军品研制标准预算基线（含公摊/审价/风险费率）" },
    create: { projectId, contractAmount: 6800000, profitTargetRate: 22, note: "军品研制标准预算基线（含公摊/审价/风险费率）" },
  });

  const catSpecs = [
    { name: "人力成本", kind: "MANPOWER", description: "项目研发、测试与管理人工投入", sortOrder: 1 },
    { name: "硬件与外协采购", kind: "PURCHASE", description: "核心机箱板卡、程控电源及军标线束外协", sortOrder: 2 },
    { name: "差旅与现场保障", kind: "OTHER", description: "客户现场联试差旅与第三方计量检测", sortOrder: 3 },
    { name: "管理与风险费率", kind: "RATE", description: "公司公摊、审价预留及技术风险费率", sortOrder: 4 },
  ];
  const cats: Record<string, string> = {};
  for (const c of catSpecs) {
    const row = await prisma.projectBudgetCategory.upsert({
      where: { projectId_name: { projectId, name: c.name } },
      update: { kind: c.kind, description: c.description, sortOrder: c.sortOrder },
      create: { projectId, ...c },
    });
    cats[c.kind] = row.id;
  }

  const items = [
    { id: "demo_bi_mp_1", categoryId: cats.MANPOWER, sortOrder: 1, title: "总体设计与项目管理", groupName: "项目组", person: "张明", personMonths: 6, monthlyCostPerPerson: 28000 },
    { id: "demo_bi_mp_2", categoryId: cats.MANPOWER, sortOrder: 2, title: "测控主控软件与联调", groupName: "软件组", person: "李工", personMonths: 14, monthlyCostPerPerson: 26000 },
    { id: "demo_bi_mp_3", categoryId: cats.MANPOWER, sortOrder: 3, title: "测控机箱与硬件开发", groupName: "硬件组", person: "王工", personMonths: 12, monthlyCostPerPerson: 25000 },
    { id: "demo_bi_mp_4", categoryId: cats.MANPOWER, sortOrder: 4, title: "采购集成与现场验收", groupName: "测试组", person: "陈工", personMonths: 10, monthlyCostPerPerson: 22000 },
    { id: "demo_bi_pu_1", categoryId: cats.PURCHASE, sortOrder: 1, title: "PXIe 综合测控机箱与主控板", unitPrice: 185000, sampleQuantity: 1, productionQuantity: 4 },
    { id: "demo_bi_pu_2", categoryId: cats.PURCHASE, sortOrder: 2, title: "高精度程控电源与矩阵开关模块", unitPrice: 92000, sampleQuantity: 1, productionQuantity: 4 },
    { id: "demo_bi_pu_3", categoryId: cats.PURCHASE, sortOrder: 3, title: "军标防爆测试线束与航空接插件", unitPrice: 38000, sampleQuantity: 2, productionQuantity: 6 },
    { id: "demo_bi_pu_4", categoryId: cats.PURCHASE, sortOrder: 4, title: "外协机柜钣金与环境试验服务", unitPrice: 120000, sampleQuantity: 1, productionQuantity: 2 },
    { id: "demo_bi_ot_1", categoryId: cats.OTHER, sortOrder: 1, title: "客户现场调研、联试与验收差旅费", amount: 185000 },
    { id: "demo_bi_ot_2", categoryId: cats.OTHER, sortOrder: 2, title: "第三方计量校准与电磁兼容检测费", amount: 140000 },
    { id: "demo_bi_rt_1", categoryId: cats.RATE, sortOrder: 1, title: "公司管理公摊费", minRate: 6, maxRate: 12, currentRate: 8 },
    { id: "demo_bi_rt_2", categoryId: cats.RATE, sortOrder: 2, title: "军品审价预留费", minRate: 2, maxRate: 5, currentRate: 3.5 },
    { id: "demo_bi_rt_3", categoryId: cats.RATE, sortOrder: 3, title: "技术与交付风险费", minRate: 3, maxRate: 8, currentRate: 5 },
  ];

  for (const item of items) {
    await prisma.projectBudgetItem.upsert({
      where: { id: item.id },
      update: { ...item, projectId },
      create: { ...item, projectId },
    });
  }
}

async function seedGantt(
  projectId: string,
  members: Record<"admin" | "zhang" | "li" | "wang" | "chen", { id: string }>,
) {
  const tasks = [
    { id: "demo_task_p1", parentId: null, wbs: "1", cat: "方案阶段", name: "方案设计与评审阶段", owner: members.zhang.id, s: -120, e: -75, bs: -120, be: -75, as: -120, ae: -75, dur: 45, eh: 240, ah: 232, prog: 100, bac: 850000, ac: 820000, bi: "demo_bi_mp_1", st: "COMPLETED", ms: false, prio: "MEDIUM", flt: 1440 },
    { id: "demo_task_1_1", parentId: "demo_task_p1", wbs: "1.1", cat: "方案设计", name: "系统总体方案与接口协议设计", owner: members.zhang.id, s: -120, e: -90, bs: -120, be: -90, as: -120, ae: -92, dur: 30, eh: 240, ah: 232, prog: 100, bac: 500000, ac: 480000, bi: "demo_bi_mp_1", st: "COMPLETED", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_1_2", parentId: "demo_task_p1", wbs: "1.2", cat: "里程碑", name: "方案设计评审里程碑", owner: members.zhang.id, s: -75, e: -75, bs: -75, be: -75, as: -75, ae: -75, dur: 0, eh: 0, ah: 0, prog: 100, bac: 350000, ac: 340000, bi: "demo_bi_mp_1", st: "COMPLETED", ms: true, prio: "HIGH", flt: 0 },
    { id: "demo_task_p2", parentId: null, wbs: "2", cat: "硬件阶段", name: "硬件研制与采购集成阶段", owner: members.wang.id, s: -74, e: -15, bs: -74, be: -20, as: -74, ae: null, dur: 60, eh: 620, ah: 634, prog: 95, bac: 2100000, ac: 2180000, bi: "demo_bi_mp_3", st: "IN_PROGRESS", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_2_1", parentId: "demo_task_p2", wbs: "2.1", cat: "硬件开发", name: "测控机箱与电源模块硬件开发", owner: members.wang.id, s: -74, e: -30, bs: -74, be: -35, as: -74, ae: -28, dur: 45, eh: 360, ah: 384, prog: 100, bac: 1200000, ac: 1260000, bi: "demo_bi_pu_1", st: "COMPLETED", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_2_2", parentId: "demo_task_p2", wbs: "2.2", cat: "采购装配", name: "关键板卡与线束采购装配", owner: members.chen.id, s: -55, e: -15, bs: -55, be: -20, as: -52, ae: null, dur: 40, eh: 260, ah: 250, prog: 90, bac: 900000, ac: 920000, bi: "demo_bi_pu_3", st: "IN_PROGRESS", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_p3", parentId: null, wbs: "3", cat: "软件联调", name: "软件开发与联合调试阶段", owner: members.li.id, s: -60, e: 25, bs: -60, be: 15, as: -60, ae: null, dur: 85, eh: 740, ah: 660, prog: 72, bac: 1650000, ac: 1480000, bi: "demo_bi_mp_2", st: "DELAYED", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_3_1", parentId: "demo_task_p3", wbs: "3.1", cat: "软件开发", name: "综合测试主控软件与驱动开发", owner: members.li.id, s: -60, e: -20, bs: -60, be: -22, as: -60, ae: -18, dur: 40, eh: 320, ah: 340, prog: 100, bac: 650000, ac: 680000, bi: "demo_bi_mp_2", st: "COMPLETED", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_3_2", parentId: "demo_task_p3", wbs: "3.2", cat: "关键联调", name: "接口联调与联试", owner: members.li.id, s: -25, e: -5, bs: -28, be: -10, as: -22, ae: null, dur: 20, eh: 240, ah: 210, prog: 65, bac: 600000, ac: 560000, bi: "demo_bi_mp_2", st: "DELAYED", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_3_3", parentId: "demo_task_p3", wbs: "3.3", cat: "软件开发", name: "故障注入与自动诊断脚本开发", owner: members.li.id, s: -20, e: 10, bs: -15, be: 10, as: -18, ae: null, dur: 30, eh: 180, ah: 110, prog: 45, bac: 400000, ac: 240000, bi: "demo_bi_mp_2", st: "IN_PROGRESS", ms: false, prio: "MEDIUM", flt: 480 },
    { id: "demo_task_p4", parentId: null, wbs: "4", cat: "验收交付", name: "验收测试与交付归档阶段", owner: members.zhang.id, s: 5, e: 60, bs: 0, be: 55, as: 5, ae: null, dur: 55, eh: 300, ah: 32, prog: 10, bac: 520000, ac: 60000, bi: "demo_bi_mp_4", st: "IN_PROGRESS", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_4_1", parentId: "demo_task_p4", wbs: "4.1", cat: "试验验证", name: "环境试验与出厂前整机拷机", owner: members.wang.id, s: 5, e: 30, bs: 0, be: 25, as: 5, ae: null, dur: 25, eh: 160, ah: 32, prog: 20, bac: 280000, ac: 60000, bi: "demo_bi_pu_4", st: "IN_PROGRESS", ms: false, prio: "HIGH", flt: 0 },
    { id: "demo_task_4_2", parentId: "demo_task_p4", wbs: "4.2", cat: "现场交付", name: "用户现场安装与验收培训", owner: members.chen.id, s: 31, e: 55, bs: 26, be: 50, as: null, ae: null, dur: 25, eh: 140, ah: 0, prog: 0, bac: 180000, ac: 0, bi: "demo_bi_mp_4", st: "NOT_STARTED", ms: false, prio: "MEDIUM", flt: 0 },
    { id: "demo_task_4_3", parentId: "demo_task_p4", wbs: "4.3", cat: "里程碑", name: "项目终验交付里程碑", owner: members.zhang.id, s: 60, e: 60, bs: 55, be: 55, as: null, ae: null, dur: 0, eh: 0, ah: 0, prog: 0, bac: 60000, ac: 0, bi: "demo_bi_mp_1", st: "NOT_STARTED", ms: true, prio: "HIGH", flt: 0 },
  ];

  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const data = {
      projectId,
      parentId: t.parentId,
      ownerMemberId: t.owner,
      taskCode: `WBS-${t.wbs}`,
      wbsCode: t.wbs,
      outlineNumber: t.wbs,
      taskCategory: t.cat,
      taskName: t.name,
      taskDescription: `${t.name}（标准演示任务）`,
      startDate: d(t.s),
      finishDate: d(t.e),
      earlyStartDate: d(t.s),
      earlyFinishDate: d(t.e),
      lateStartDate: d(t.s),
      lateFinishDate: d(t.e),
      baselineStartDate: d(t.bs),
      baselineFinishDate: d(t.be),
      actualStartDate: t.as === null ? "" : d(t.as),
      actualEndDate: t.ae === null ? "" : d(t.ae),
      durationDays: t.dur,
      durationMinutes: t.dur * 480,
      estimatedWorkHours: t.eh,
      actualWorkHours: t.ah,
      progress: t.prog,
      baselineCost: t.bac,
      budgetAtCompletion: t.bac,
      actualCost: t.ac,
      budgetItemId: t.bi,
      scheduleStatus: t.st,
      isMilestone: t.ms,
      userPriority: t.prio,
      effectivePriority: t.prio,
      totalFloatMinutes: t.flt,
      freeFloatMinutes: t.flt,
      sortOrder: i + 1,
    };
    await prisma.projectGanttTask.upsert({ where: { id: t.id }, update: data, create: { id: t.id, ...data } });
    if (t.parentId !== null) {
      await prisma.projectGanttTaskOwner.upsert({
        where: { taskId_projectMemberId: { taskId: t.id, projectMemberId: t.owner } },
        update: { unitsPercent: 100, plannedWorkHours: t.eh },
        create: { taskId: t.id, projectMemberId: t.owner, unitsPercent: 100, plannedWorkHours: t.eh },
      });
    }
  }

  const deps: Array<[string, string]> = [
    ["demo_task_1_1", "demo_task_1_2"],
    ["demo_task_1_2", "demo_task_2_1"],
    ["demo_task_1_2", "demo_task_3_1"],
    ["demo_task_2_1", "demo_task_2_2"],
    ["demo_task_3_1", "demo_task_3_2"],
    ["demo_task_2_2", "demo_task_3_2"],
    ["demo_task_3_2", "demo_task_4_1"],
    ["demo_task_3_3", "demo_task_4_1"],
    ["demo_task_4_1", "demo_task_4_2"],
    ["demo_task_4_2", "demo_task_4_3"],
  ];
  for (const [pred, succ] of deps) {
    await prisma.projectGanttDependency.upsert({
      where: { predecessorTaskId_successorTaskId: { predecessorTaskId: pred, successorTaskId: succ } },
      update: { projectId, type: 1, lag: 0 },
      create: { projectId, predecessorTaskId: pred, successorTaskId: succ, type: 1, lag: 0 },
    });
  }
}

async function seedMattersAndRisks(projectId: string) {
  const matters = [
    {
      id: "demo_matter_1", code: "Matter001", sortOrder: 1, title: "解决主控软件与军标 1553B 总线联调丢帧问题",
      ganttTaskId: "demo_task_3_2", taskName: "接口联调与联试", owner: "李工", status: "IN_PROGRESS", priority: "HIGH",
      health: "OFF_TRACK", riskStatus: "OPEN", progress: 65, ps: -20, pe: -4, as: -19, ae: null, due: -4,
      desc: "高负载 1kHz 采集工况下总线偶发丢帧，阻塞联试签字。",
      issue: "已定位驱动 DMA 缓冲竞争，正协同硬件组调整中断优先级并复测。",
      risk: "若本周无法闭环将导致环境试验顺延 5~7 天。",
    },
    {
      id: "demo_matter_2", code: "Matter002", sortOrder: 2, title: "补齐防爆航空线束第二批到货检验并完成装机",
      ganttTaskId: "demo_task_2_2", taskName: "关键板卡与线束采购装配", owner: "陈工", status: "IN_PROGRESS", priority: "HIGH",
      health: "AT_RISK", riskStatus: "OPEN", progress: 85, ps: -35, pe: -2, as: -34, ae: null, due: -2,
      desc: "军标接插件供应商交期波动，剩余 2 套线束待到货导通复测。",
      issue: "已派驻跟催，预计后天加急空运抵达并连夜装机。",
      risk: "到货延迟将直接影响整机拷机前装配完整性。",
    },
    {
      id: "demo_matter_3", code: "Matter003", sortOrder: 3, title: "完成故障注入与自动诊断脚本 28 项核心用例评审",
      ganttTaskId: "demo_task_3_3", taskName: "故障注入与自动诊断脚本开发", owner: "李工", status: "IN_PROGRESS", priority: "NORMAL",
      health: "AT_RISK", riskStatus: "OPEN", progress: 45, ps: -15, pe: 8, as: -14, ae: null, due: 8,
      desc: "与接口联调并行推进，存在李工工时冲突，需协调资源排班。",
      issue: "已拆出 8 个通用脚本由王工协助验证边界条件。",
      risk: "关键人并行任务冲突可能导致脚本交付延期。",
    },
    {
      id: "demo_matter_4", code: "Matter004", sortOrder: 4, title: "落实第三方环境试验室高低温与电磁兼容排期",
      ganttTaskId: "demo_task_4_1", taskName: "环境试验与出厂前整机拷机", owner: "王工", status: "IN_PROGRESS", priority: "NORMAL",
      health: "HEALTHY", riskStatus: "MITIGATED", progress: 40, ps: -5, pe: 12, as: -4, ae: null, due: 12,
      desc: "提前锁定 202所环境试验室 10 天窗口，避免年底排队。",
      issue: "已完成试验大纲预审与工装接口核对。",
      risk: "试验窗口一旦错过需顺延两周。",
    },
    {
      id: "demo_matter_5", code: "Matter005", sortOrder: 5, title: "客户现场安装环境勘察与验收培训大纲确认",
      ganttTaskId: "demo_task_4_2", taskName: "用户现场安装与验收培训", owner: "张明", status: "PENDING", priority: "LOW",
      health: "HEALTHY", riskStatus: "NONE", progress: 0, ps: 15, pe: 35, as: null, ae: null, due: 35,
      desc: "与中航工业某研究所对接机房供电、接地与验收人员名单。",
      issue: "待整机拷机启动后发函确认现场窗口。",
      risk: "",
    },
    {
      id: "demo_matter_6", code: "Matter006", sortOrder: 6, title: "完成总体技术方案与 ICD 接口控制文件基线评审",
      ganttTaskId: "demo_task_1_2", taskName: "方案设计评审里程碑", owner: "张明", status: "DONE", priority: "HIGH",
      health: "HEALTHY", riskStatus: "CLOSED", progress: 100, ps: -110, pe: -75, as: -110, ae: -75, due: -75,
      desc: "客户专家组评审通过并冻结 V1.0 接口基线。",
      issue: "所有评审意见已闭环归档。",
      risk: "",
    },
  ];

  for (const m of matters) {
    const data = {
      projectId, matterCode: m.code, sortOrder: m.sortOrder, title: m.title,
      ganttTaskId: m.ganttTaskId, taskName: m.taskName, description: m.desc,
      dueDate: d(m.due), status: m.status, owner: m.owner, priority: m.priority,
      plannedStartDate: d(m.ps), actualStartDate: m.as === null ? "" : d(m.as),
      plannedEndDate: d(m.pe), actualEndDate: m.ae === null ? "" : d(m.ae),
      progress: m.progress, health: m.health, issueAndAction: m.issue,
      risk: m.risk, riskStatus: m.riskStatus,
    };
    await prisma.weeklyItem.upsert({ where: { id: m.id }, update: data, create: { id: m.id, ...data } });
    await prisma.weeklyItemGanttTask.upsert({
      where: { weeklyItemId_ganttTaskId: { weeklyItemId: m.id, ganttTaskId: m.ganttTaskId } },
      update: {},
      create: { weeklyItemId: m.id, ganttTaskId: m.ganttTaskId },
    });
  }

  const risks = [
    {
      id: "demo_risk_1", sortOrder: 1, code: "Risk001", ganttTaskId: "demo_task_3_2", weeklyItemId: "demo_matter_1",
      name: "1553B 总线高负载联调丢帧导致关键路径延期", linked: "Matter001", category: "技术风险",
      trigger: "联试连续 4 小时误码率超阈值或单帧延迟 > 2ms", probability: "高", impact: "高", level: "高",
      response: "抽调底层驱动专家双人结对攻关，准备备用 FPGA 硬件缓冲固件方案。", owner: "李工", status: "应对中", target: 3,
    },
    {
      id: "demo_risk_2", sortOrder: 2, code: "Risk002", ganttTaskId: "demo_task_2_2", weeklyItemId: "demo_matter_2",
      name: "军标航空接插件二批交付逾期影响整机装配", linked: "Matter002", category: "供应链风险",
      trigger: "供应商二次承诺交期延迟超过 3 个工作日", probability: "中", impact: "高", level: "高",
      response: "启动合格备选供应商调拨库存，优先保障 2 台样机先行进入环境试验。", owner: "陈工", status: "监控中", target: 5,
    },
    {
      id: "demo_risk_3", sortOrder: 3, code: "Risk003", ganttTaskId: "demo_task_3_3", weeklyItemId: "demo_matter_3",
      name: "软件负责人李工双任务并行导致资源过载冲突", linked: "Matter003", category: "资源风险",
      trigger: "同一负责人周工时负荷超过 140% 且连续两周进度滞后", probability: "高", impact: "中", level: "中",
      response: "优先保障关键路径联调，将非关键诊断脚本拆分 30% 给王工与外协测试协助。", owner: "张明", status: "应对中", target: 7,
    },
    {
      id: "demo_risk_4", sortOrder: 4, code: "Risk004", ganttTaskId: "demo_task_4_1", weeklyItemId: "demo_matter_4",
      name: "第三方电磁兼容与环境试验排期紧张及审价超支", linked: "Matter004", category: "成本与进度风险",
      trigger: "试验一次未通过需复测或实际成本偏差超预算 8%", probability: "低", impact: "中", level: "低",
      response: "出厂前开展摸底预测试，严控变更签证并保留 5% 风险费池。", owner: "王工", status: "识别中", target: 20,
    },
  ];

  for (const r of risks) {
    const data = {
      projectId, sortOrder: r.sortOrder, riskCode: r.code, ganttTaskId: r.ganttTaskId, weeklyItemId: r.weeklyItemId,
      riskName: r.name, linkedItemName: r.linked, category: r.category, trigger: r.trigger,
      probability: r.probability, impact: r.impact, level: r.level, response: r.response,
      owner: r.owner, status: r.status, targetDate: d(r.target),
    };
    await prisma.riskRegisterItem.upsert({ where: { id: r.id }, update: data, create: { id: r.id, ...data } });
    await prisma.riskRegisterItemWeeklyItem.upsert({
      where: { riskItemId_weeklyItemId: { riskItemId: r.id, weeklyItemId: r.weeklyItemId } },
      update: {},
      create: { riskItemId: r.id, weeklyItemId: r.weeklyItemId },
    });
  }
}

async function seedDeliverablesAndProcurement(
  projectId: string,
  members: Record<"admin" | "zhang" | "li" | "wang" | "chen", { id: string }>,
) {
  const deliverables = [
    {
      id: "demo_deliv_1", name: "综合测试主控与诊断软件 V2.1", quantity: 1, unit: "套",
      type: DeliverableType.SOFTWARE, outsourceMode: OutsourceMode.NO, sortOrder: 1,
      linkedGanttTaskId: "demo_task_3_2", remark: "含 1553B/ARINC429 驱动与自动测试引擎",
      lifecycleStatus: DeliverableLifecycleStatus.IN_PROGRESS, gitUrl: "https://git.ceastar.local/f26007/ats-master", gitRef: "release/v2.1-rc1",
    },
    {
      id: "demo_deliv_2", name: "PXIe 综合测控机箱整机", quantity: 4, unit: "台",
      type: DeliverableType.HARDWARE, outsourceMode: OutsourceMode.PARTIAL, sortOrder: 2,
      linkedGanttTaskId: "demo_task_2_1", remark: "含电源模块、主控板与军标机柜集成",
      lifecycleStatus: DeliverableLifecycleStatus.READY_FOR_REVIEW, hasPrototype: true, prototypeQuantity: 1, massProductionQuantity: 4,
    },
    {
      id: "demo_deliv_3", name: "军标防爆测试线束与转接工装", quantity: 8, unit: "套",
      type: DeliverableType.HARDWARE, outsourceMode: OutsourceMode.YES, sortOrder: 3,
      linkedGanttTaskId: "demo_task_2_2", remark: "外协定制，配套 4 台整机及备件",
      lifecycleStatus: DeliverableLifecycleStatus.IN_PROGRESS, hasPrototype: true, prototypeQuantity: 2, massProductionQuantity: 6,
    },
    {
      id: "demo_deliv_4", name: "故障注入与自动诊断脚本库", quantity: 1, unit: "套",
      type: DeliverableType.SOFTWARE, outsourceMode: OutsourceMode.NO, sortOrder: 4,
      linkedGanttTaskId: "demo_task_3_3", remark: "覆盖 28 项核心故障注入场景",
      lifecycleStatus: DeliverableLifecycleStatus.IN_PROGRESS, gitUrl: "https://git.ceastar.local/f26007/diag-scripts", gitRef: "main",
    },
  ];

  for (const item of deliverables) {
    await prisma.projectDeliverable.upsert({
      where: { id: item.id },
      update: {
        projectId, name: item.name, quantity: item.quantity, unit: item.unit,
        type: item.type, outsourceMode: item.outsourceMode, sortOrder: item.sortOrder,
        linkedGanttTaskId: item.linkedGanttTaskId, remark: item.remark,
      },
      create: {
        id: item.id, projectId, name: item.name, quantity: item.quantity, unit: item.unit,
        type: item.type, outsourceMode: item.outsourceMode, sortOrder: item.sortOrder,
        linkedGanttTaskId: item.linkedGanttTaskId, remark: item.remark,
      },
    });
    await prisma.projectDeliverableStatus.upsert({
      where: { deliverableId: item.id },
      update: {
        lifecycleStatus: item.lifecycleStatus, gitUrl: item.gitUrl ?? "", gitRef: item.gitRef ?? "",
        hasPrototype: item.hasPrototype ?? false, prototypeQuantity: item.prototypeQuantity ?? 0,
        massProductionQuantity: item.massProductionQuantity ?? 0,
      },
      create: {
        deliverableId: item.id, lifecycleStatus: item.lifecycleStatus, gitUrl: item.gitUrl ?? "",
        gitRef: item.gitRef ?? "", hasPrototype: item.hasPrototype ?? false,
        prototypeQuantity: item.prototypeQuantity ?? 0, massProductionQuantity: item.massProductionQuantity ?? 0,
      },
    });
  }

  const procurements = [
    {
      id: "demo_proc_1", deliverableId: "demo_deliv_2", stage: DeliveryStage.MASS_PRODUCTION,
      name: "PXIe-18槽加固测控机箱与主控板", specification: "军温级 -40℃~70℃ / 18槽",
      plannedQuantity: 5, orderedQuantity: 5, receivedQuantity: 5, acceptedQuantity: 5, unit: "套",
      unitPrice: 185000, plannedAmount: 925000, orderAmount: 910000, actualAmount: 910000,
      status: ProcurementStatus.ACCEPTED, buyerMemberId: members.chen.id, supplierName: "中电科某仪器厂",
      purchaseRequestNo: "PR-F26007-001", orderNo: "PO-2026-0701",
      expectedArrivalDate: offsetDate(-40), actualArrivalDate: offsetDate(-38),
      budgetItemId: "demo_bi_pu_1", ganttTaskId: "demo_task_2_1", note: "已全部验收合格入库",
    },
    {
      id: "demo_proc_2", deliverableId: "demo_deliv_2", stage: DeliveryStage.MASS_PRODUCTION,
      name: "高精度程控电源与矩阵开关模块", specification: "0-60V/20A 低纹波",
      plannedQuantity: 5, orderedQuantity: 5, receivedQuantity: 5, acceptedQuantity: 4, unit: "套",
      unitPrice: 92000, plannedAmount: 460000, orderAmount: 455000, actualAmount: 364000,
      status: ProcurementStatus.INSPECTING, buyerMemberId: members.chen.id, supplierName: "北京某测控科技有限公司",
      purchaseRequestNo: "PR-F26007-002", orderNo: "PO-2026-0712",
      expectedArrivalDate: offsetDate(-15), actualArrivalDate: offsetDate(-12),
      budgetItemId: "demo_bi_pu_2", ganttTaskId: "demo_task_2_1", note: "第 5 套待完成老化复检",
    },
    {
      id: "demo_proc_3", deliverableId: "demo_deliv_3", stage: DeliveryStage.MASS_PRODUCTION,
      name: "军标防爆测试线束与航空接插件", specification: "GJB599-III 屏蔽组件",
      plannedQuantity: 8, orderedQuantity: 8, receivedQuantity: 6, acceptedQuantity: 6, unit: "套",
      unitPrice: 38000, plannedAmount: 304000, orderAmount: 304000, actualAmount: 228000,
      status: ProcurementStatus.PARTIALLY_RECEIVED, buyerMemberId: members.chen.id, supplierName: "航天电器某协作厂",
      purchaseRequestNo: "PR-F26007-003", orderNo: "PO-2026-0725",
      expectedArrivalDate: offsetDate(-3), actualArrivalDate: null,
      budgetItemId: "demo_bi_pu_3", ganttTaskId: "demo_task_2_2", note: "剩余 2 套加急空运在途，已关联 Risk002",
    },
    {
      id: "demo_proc_4", deliverableId: "demo_deliv_2", stage: DeliveryStage.PROTOTYPE,
      name: "外协机柜钣金加工与环境试验服务", specification: "含盐雾/高低温/EMC",
      plannedQuantity: 3, orderedQuantity: 3, receivedQuantity: 1, acceptedQuantity: 1, unit: "项",
      unitPrice: 120000, plannedAmount: 360000, orderAmount: 348000, actualAmount: 116000,
      status: ProcurementStatus.ORDERED, buyerMemberId: members.wang.id, supplierName: "202所环境可靠性中心",
      purchaseRequestNo: "PR-F26007-004", orderNo: "PO-2026-0740",
      expectedArrivalDate: offsetDate(18), actualArrivalDate: null,
      budgetItemId: "demo_bi_pu_4", ganttTaskId: "demo_task_4_1", note: "样机试验已完成，批产试验窗口已锁定",
    },
  ];

  for (const p of procurements) {
    const data = { projectId, sourceType: ProcurementSourceType.MANUAL, ...p };
    await prisma.projectProcurementItem.upsert({ where: { id: p.id }, update: data, create: data });
  }
}

async function seedCollaborationAndTodos(
  projectId: string,
  users: Record<string, { id: string; displayName: string }>,
  members: Record<"admin" | "zhang" | "li" | "wang" | "chen", { id: string }>,
) {
  const thread1 = await prisma.collaborationThread.upsert({
    where: { id: "demo_thread_1" },
    update: { title: "1553B 总线联调丢帧与关键路径抢工协同", lastMessageAt: offsetDate(-1) },
    create: {
      id: "demo_thread_1", projectId, kind: "MATTER", entityType: "WEEKLY_ITEM", entityId: "demo_matter_1",
      title: "1553B 总线联调丢帧与关键路径抢工协同",
      createdByAccountId: users.pm_zhang.id, createdByName: users.pm_zhang.displayName,
      lastMessageAt: offsetDate(-1),
    },
  });

  const thread2 = await prisma.collaborationThread.upsert({
    where: { id: "demo_thread_2" },
    update: { title: "防爆航空线束二批到货与拷机排期确认", lastMessageAt: offsetDate(-1) },
    create: {
      id: "demo_thread_2", projectId, kind: "MANUAL", entityType: "PROJECT", entityId: projectId,
      title: "防爆航空线束二批到货与拷机排期确认",
      createdByAccountId: users.pm_zhang.id, createdByName: users.pm_zhang.displayName,
      lastMessageAt: offsetDate(-1),
    },
  });

  const participants = [
    { threadId: thread1.id, accountId: users.pm_zhang.id, memberId: members.zhang.id, name: "张明", role: "OWNER" },
    { threadId: thread1.id, accountId: users.eng_li.id, memberId: members.li.id, name: "李工", role: "MEMBER" },
    { threadId: thread1.id, accountId: users.eng_wang.id, memberId: members.wang.id, name: "王工", role: "MEMBER" },
    { threadId: thread2.id, accountId: users.pm_zhang.id, memberId: members.zhang.id, name: "张明", role: "OWNER" },
    { threadId: thread2.id, accountId: users.eng_chen.id, memberId: members.chen.id, name: "陈工", role: "MEMBER" },
    { threadId: thread2.id, accountId: users.eng_wang.id, memberId: members.wang.id, name: "王工", role: "MEMBER" },
  ];
  for (const p of participants) {
    await prisma.collaborationParticipant.upsert({
      where: { threadId_accountId: { threadId: p.threadId, accountId: p.accountId } },
      update: { displayName: p.name, participantRole: p.role, projectMemberId: p.memberId },
      create: { threadId: p.threadId, accountId: p.accountId, projectMemberId: p.memberId, displayName: p.name, participantRole: p.role },
    });
  }

  const msgs = [
    {
      id: "demo_msg_1", threadId: thread1.id, sender: users.pm_zhang,
      content: "@李工 接口联调与联试已超计划结束日 5 天且处于关键路径，请今天下班前更新 DMA 缓冲修复压测结论；@王工 请同步配合排查硬件中断响应。",
      mentions: [users.eng_li, users.eng_wang],
    },
    {
      id: "demo_msg_2", threadId: thread1.id, sender: users.eng_li,
      content: "@张明 已复现 1kHz 丢帧根因，今天完成双缓冲重构并通宵拷机 12 小时；另外故障注入脚本与联调重叠，建议把非核心脚本分流一部分给 @王工。",
      mentions: [users.pm_zhang, users.eng_wang],
    },
    {
      id: "demo_msg_3", threadId: thread2.id, sender: users.eng_chen,
      content: "@张明 @王工 航天电器协作厂已发加急空运单号，剩余 2 套军标线束预计后天上午到货，当天下午可完成导通复检与装机。",
      mentions: [users.pm_zhang, users.eng_wang],
    },
  ];
  for (const m of msgs) {
    await prisma.collaborationMessage.upsert({
      where: { id: m.id },
      update: { content: m.content },
      create: {
        id: m.id, projectId, threadId: m.threadId,
        senderAccountId: m.sender.id, senderName: m.sender.displayName, content: m.content,
      },
    });
    for (const target of m.mentions) {
      await prisma.collaborationMention.upsert({
        where: { messageId_accountId: { messageId: m.id, accountId: target.id } },
        update: { displayName: target.displayName },
        create: { messageId: m.id, accountId: target.id, displayName: target.displayName },
      });
    }
  }

  const todos = [
    {
      id: "demo_todo_1", title: "跟进关键路径任务「接口联调与联试」延期闭环",
      detail: "Matter001 已逾期，需确认 1553B 丢帧压测结论并更新甘特进度至 100%。",
      targetRole: "MEMBER", targetAccountId: users.eng_li.id, targetPersonName: "李工",
      type: "WEEKLY_ITEM_OVERDUE", status: "OPEN", dueAt: offsetDate(1),
      collaborationThreadId: thread1.id, collaborationMessageId: "demo_msg_1",
    },
    {
      id: "demo_todo_2", title: "响应 @提及：协调李工双任务资源冲突与脚本分流",
      detail: "接口联调与故障注入脚本时间重叠，请项目经理确认人力调配方案。",
      targetRole: "PROJECT_MANAGER", targetAccountId: users.pm_zhang.id, targetPersonName: "张明",
      type: "COLLABORATION_MENTION", status: "OPEN", dueAt: offsetDate(2),
      collaborationThreadId: thread1.id, collaborationMessageId: "demo_msg_2",
    },
    {
      id: "demo_todo_3", title: "核验收货：军标防爆测试线束二批到货导通复检",
      detail: "采购单 PO-2026-0725 剩余 2 套到货后需立即完成入库检验并更新 Risk002。",
      targetRole: "MEMBER", targetAccountId: users.eng_chen.id, targetPersonName: "陈工",
      type: "CUSTOM", status: "OPEN", dueAt: offsetDate(3),
      collaborationThreadId: thread2.id, collaborationMessageId: "demo_msg_3",
    },
  ];
  for (const t of todos) {
    await prisma.todoItem.upsert({
      where: { id: t.id },
      update: { ...t, projectId },
      create: { ...t, projectId },
    });
  }
}

async function seedArchiveProjectData(projectId: string, zhaoMemberId: string) {
  await prisma.projectBudgetSetting.upsert({
    where: { projectId },
    update: { contractAmount: 3200000, profitTargetRate: 20, note: "已结项归档项目（只读禁写演示）" },
    create: { projectId, contractAmount: 3200000, profitTargetRate: 20, note: "已结项归档项目（只读禁写演示）" },
  });
  await prisma.projectGanttTask.upsert({
    where: { id: "demo_arch_task_1" },
    update: { progress: 100, scheduleStatus: "COMPLETED" },
    create: {
      id: "demo_arch_task_1", projectId, ownerMemberId: zhaoMemberId, taskCode: "ARC-1", wbsCode: "1",
      outlineNumber: "1", taskCategory: "验收归档", taskName: "历史交付终验与资料移交",
      startDate: d(-90), finishDate: d(-45), baselineStartDate: d(-90), baselineFinishDate: d(-45),
      actualStartDate: d(-90), actualEndDate: d(-46), durationDays: 45, durationMinutes: 45 * 480,
      estimatedWorkHours: 160, actualWorkHours: 152, progress: 100, baselineCost: 320000,
      budgetAtCompletion: 320000, actualCost: 305000, scheduleStatus: "COMPLETED", sortOrder: 1,
    },
  });
  await prisma.weeklyItem.upsert({
    where: { id: "demo_arch_matter_1" },
    update: { status: "DONE", progress: 100 },
    create: {
      id: "demo_arch_matter_1", projectId, matterCode: "Matter001", sortOrder: 1,
      title: "历史交付验收报告签字归档", ganttTaskId: "demo_arch_task_1", taskName: "历史交付终验与资料移交",
      owner: "赵芳", status: "DONE", priority: "NORMAL", health: "HEALTHY", riskStatus: "CLOSED",
      progress: 100, plannedStartDate: d(-60), plannedEndDate: d(-45), actualStartDate: d(-60), actualEndDate: d(-46),
      dueDate: d(-45),
    },
  });
}

async function main() {
  const { users, projMain, projArchive, membersMain, membersArchive } = await seedAccountsAndProjects();
  await seedBudget(projMain.id);
  await seedGantt(projMain.id, membersMain);
  await seedMattersAndRisks(projMain.id);
  await seedDeliverablesAndProcurement(projMain.id, membersMain);
  await seedCollaborationAndTodos(projMain.id, users, membersMain);
  await seedArchiveProjectData(projArchive.id, membersArchive.zhao.id);
  await seedProjectDocuments(prisma, projMain.id, projArchive.id);
  console.log(`✅ 全场景标准示例数据初始化完成：${projMain.code} (${projMain.id}) 与 ${projArchive.code} (${projArchive.id})`);
}

main()
  .catch((err) => {
    console.error("❌ 示例数据初始化失败:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
