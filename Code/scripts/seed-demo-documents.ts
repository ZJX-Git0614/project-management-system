import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { getProjectDocumentPath } from "../src/lib/project-document-storage";

interface DemoDocumentSpec {
  id: string;
  projectId: string;
  directoryKey: string;
  originalName: string;
  storedName: string;
  uploadedBy: string;
  content: string;
}

const DOC_F26007_TECH = `# F26007 综合测试保障系统研制总体技术方案与接口规范

## 1. 项目概述与系统架构
- **项目编号**：F26007（某型综合测试保障系统研制项目）
- **使用单位**：中航工业某研究所
- **交付规模**：PXIe-18槽加固测控机箱整机 4 套（另含样机 1 套）、高精度程控电源与矩阵开关模块、GJB599-III 军标防爆测试线束 8 套、综合测试主控与诊断软件 V2.1。

## 2. 关键总线与电气接口指标
| 接口类型 | 协议标准 | 速率/量程 | 核心性能指标 |
| --- | --- | --- | --- |
| 航空数据总线 | MIL-STD-1553B 双余度 | 1 Mbps | 1kHz 采集工况丢帧率 = 0%，单帧延迟 ≤ 1.5ms |
| 航电通信总线 | ARINC429（16收/8发） | 12.5/100 kbps | 误码率 < 10^-9，支持时间戳同步 |
| 程控激励电源 | 0~60V / 20A 低纹波 | 纹波 ≤ 5mVrms | 过压/过流保护响应时间 ≤ 2ms |
| 航空线束接口 | GJB599-III 防爆屏蔽 | 绝缘电阻 ≥ 100MΩ | 屏蔽层 360° 端接，耐压 1500V AC |

## 3. 接口联试验收标准
1. **总线零丢帧标准**：1553B 与 ARINC429 在 1kHz 高负载并发采集下连续运行 24 小时，丢帧次数必须为 0，驱动 DMA 双缓冲零溢出。
2. **时序与实时性**：单帧总线指令到激励响应的端到端延迟 ≤ 1.5ms（超 2ms 触发 Risk001 告警）。
3. **故障注入覆盖**：28 项核心故障注入与自动诊断脚本用例执行通过率 100%，故障定位准确率 ≥ 98%。
4. **软件基线冻结**：主控软件 V2.1 须在联试通过后冻结 Git Tag（\`release/v2.1-final\`）并生成 MD5 校验摘要。

## 4. 硬件环境适应性与可靠性要求
- **工作温度**：-40℃ ~ +70℃（储存温度 -55℃ ~ +85℃），通过 202 所高低温循环与湿热试验。
- **电磁兼容（EMC）**：满足 GJB151B-2013 军用设备传导发射（CE102）与辐射抗扰度（RS103）要求。
- **可靠性指标**：整机平均故障间隔时间 MTBF ≥ 2500 小时，平均修复时间 MTTR ≤ 30 分钟。
`;

const DOC_F26007_RISK_CHANGE = `# F26007 项目变更控制与风险分级管理制度

## 1. 风险分级与响应时限
为确保 F26007 研制进度与质量受控，项目风险按概率与影响矩阵划分为高、中、低三级：
- **高风险（红灯，如 Risk001/Risk002）**：
  - 响应时限：**24 小时内**由责任人提交书面应急攻关与备选方案，项目经理组织每日站会跟踪；
  - 升级机制：若 **48 小时内**未出现明确缓解趋势或导致关键路径顺延 > 3 天，必须升级至分管副总与技术委员会协调增援。
- **中风险（黄灯，如 Risk003）**：
  - 响应时限：**3 个工作日内**制定缓解措施并纳入周报（WeeklyItem）持续追踪；
  - 资源冲突红线：同一研发人员并行任务周工时负荷超过 **120%**（或连续两周超 140%）时，项目经理须强制拆分至少 30% 非关键路径任务进行人力分流。
- **低风险（蓝灯，如 Risk004）**：
  - 响应时限：**每两周**在项目例会复核一次触发条件与应对预案。

## 2. 预算超支审批红线与成本控制
本项目合同额 680 万元，目标毛利率 **22%**，预算包含公司管理公摊费（8%）、军品审价预留费（3.5%）及技术与交付风险费（5%，计 34 万元）：
1. **一级预警红线**：单项预算执行偏差 **> 5%** 或项目累计成本偏差 **> 3%**（约 20.4 万元）时，责任人须在 2 个工作日内向项目经理提交偏差分析与纠偏计划。
2. **二级审批红线（CCB 强制审批）**：触发以下任一条件必须提交公司变更控制委员会（CCB）及财务总监会签审批，未获批不得追加采购或外协付款：
   - 项目累计实际成本超支 **> 8%**（CPI < 0.92）；
   - 预计毛利率跌破目标红线 **22%**；
   - 动用 5% 技术与交付风险费池累计超过 **50%**（即 17 万元）。

## 3. 变更评审流程（ECR → CCB → 基线发布）
1. **变更申请**：由提出方填写《工程变更申请单（ECR）》，写明技术原因、关联 WBS 任务及成本/工期影响。
2. **三维影响评估**：项目经理组织软件、硬件、采购及财务在 3 个工作日内完成技术、进度、成本三维评估。
3. **分级审批**：不影响合同额且关键里程碑顺延 ≤ 5 天由项目经理审批；涉及合同额变化、技术指标变更或关键里程碑顺延 **> 5 天**须提交 CCB 评审并取得中航工业某研究所书面签证。
4. **基线重发布**：审批通过后同步更新甘特基线、预算台账与受控文档版本。
`;

const DOC_F26007_ACCEPTANCE = `# F26007 出厂验收与交付物评审大纲

## 1. 软硬件交付物清单
| 序号 | 交付物名称 | 类型 | 数量 | 交付形式与验收依据 |
| --- | --- | --- | --- | --- |
| 1 | PXIe 综合测控机箱整机 | 硬件 | 4 台 | 含合格证、装箱清单、设备履历书、202 所环境与 EMC 检测报告 |
| 2 | 军标防爆测试线束与转接工装 | 硬件 | 8 套 | 含 GJB599-III 导通/耐压/绝缘检验报告（含 PO-2026-0725 二批补齐项） |
| 3 | 综合测试主控与诊断软件 V2.1 | 软件 | 1 套 | 含受控安装包、源码光盘、MD5 校验值、用户使用维护手册 |
| 4 | 故障注入与自动诊断脚本库 | 软件 | 1 套 | 含 28 项标准故障注入用例脚本与自动化测试报告 |

## 2. 联调缺陷清零标准
出厂评审（FAT）与终验前必须严格满足以下缺陷清零门槛：
- **致命缺陷（P0，如系统死机、1553B 总线丢帧、电源过压失控）**：必须 **100% 归零**，不允许任何带病出厂。
- **严重缺陷（P1，如核心功能不可用、诊断误报率超标）**：必须 **100% 归零**并完成完整回归验证。
- **一般缺陷（P2，如界面排版、日志导出格式）**：修复率 **≥ 95%**，剩余遗留项须列入《遗留问题清单》并由客户代表书面签字豁免。
- **回归测试要求**：所有已关闭缺陷的自动化与人工回归测试通过率必须达到 **100%**。

## 3. 客户签收条件（SAT 终验）
中航工业某研究所正式签署《项目终验交付单》与《货物签收单》须同时满足：
1. **第三方检测合格**：取得 202 所环境可靠性中心出具的高低温、盐雾及 GJB151B 电磁兼容合格报告。
2. **现场试运行达标**：4 台整机在客户机房完成安装连线后，连续 **72 小时**满载试运行零致命/严重故障。
3. **运维培训验收**：完成客户 8 名运维与测试人员不少于 **16 学时**的理论与实操培训，考核通过率 100% 并签署《培训记录表》。
4. **审价与文档归档**：按目录规范移交 16 类阶段完整技术与审价支撑材料。
`;

const DOC_F25088_ARCHIVE = `# F25088 历史交付归档总结报告

## 1. 归档项目概况
- **项目编号**：F25088（历史交付归档演示项目）
- **归档编号**：ARC-2025-088
- **使用单位**：航天科工某研究院
- **合同金额**：320 万元（交付 2 台遥测数据记录仪，已正式结项并进入只读保护状态）

## 2. 结项绩效与财务结论
- **最终实际成本**：241.28 万元，最终实际毛利率 **24.6%**（高于 20% 目标毛利率）。
- **交付状态**：全部软硬件资产与验收报告已由赵芳完成移交归档，项目状态已锁定为 COMPLETED，禁止任何业务写操作。
- **隔离标识**：本报告仅归属于 F25088 项目知识库范围，不应在 F26007 等其他项目中被跨项目检索命中。
`;

export async function seedProjectDocuments(
  prisma: PrismaClient,
  mainProjectId: string,
  archiveProjectId: string,
) {
  const docs: DemoDocumentSpec[] = [
    {
      id: "demo_doc_f26007_1",
      projectId: mainProjectId,
      directoryKey: "6.1《设计方案》",
      originalName: "F26007_综合测试保障系统研制总体技术方案与接口规范.md",
      storedName: "demo_doc_f26007_1.md",
      uploadedBy: "张明",
      content: DOC_F26007_TECH,
    },
    {
      id: "demo_doc_f26007_2",
      projectId: mainProjectId,
      directoryKey: "15.2风险管理",
      originalName: "F26007_项目变更控制与风险分级管理制度.md",
      storedName: "demo_doc_f26007_2.md",
      uploadedBy: "张明",
      content: DOC_F26007_RISK_CHANGE,
    },
    {
      id: "demo_doc_f26007_3",
      projectId: mainProjectId,
      directoryKey: "9.1《测试大纲》",
      originalName: "F26007_出厂验收与交付物评审大纲.md",
      storedName: "demo_doc_f26007_3.md",
      uploadedBy: "王工",
      content: DOC_F26007_ACCEPTANCE,
    },
    {
      id: "demo_doc_f25088_1",
      projectId: archiveProjectId,
      directoryKey: "13.1《项目执行过程总结报告》",
      originalName: "F25088_历史交付归档总结报告.md",
      storedName: "demo_doc_f25088_1.md",
      uploadedBy: "赵芳",
      content: DOC_F25088_ARCHIVE,
    },
  ];

  for (const doc of docs) {
    const filePath = getProjectDocumentPath(doc.projectId, doc.storedName);
    await mkdir(dirname(filePath), { recursive: true });
    const buffer = Buffer.from(doc.content, "utf8");
    await writeFile(filePath, buffer);

    const data = {
      projectId: doc.projectId,
      directoryKey: doc.directoryKey,
      originalName: doc.originalName,
      storedName: doc.storedName,
      mimeType: "text/markdown; charset=utf-8",
      sizeBytes: buffer.byteLength,
      uploadedBy: doc.uploadedBy,
      storageProvider: "LOCAL",
      cloudPath: "",
    };
    await prisma.projectDocumentFile.upsert({
      where: { id: doc.id },
      update: data,
      create: { id: doc.id, ...data },
    });
  }
}
