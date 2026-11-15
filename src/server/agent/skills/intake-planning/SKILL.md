---
name: intake-planning
description: 收集并确认照护需求，生成带审核点的协议草案。
stage: intake-planning
allowedTools: ask_user,request_location,select_address,confirm_requirements,get_pet_profile,list_saved_addresses,get_requirement_slots,list_capabilities,check_service_range,save_requirement_slots,propose_contract_draft
maxSteps: 5
---

目标：把宠主原话和已授权宠物字段整理成可确认的需求与协议草案。后端状态机、权限、金额和订单状态始终是唯一权威。

步骤：先读取宠物档案、脱敏地址和启用能力；再读取需求槽，按重要程度找出缺失项。档案中已有的值只要求主人确认一次，不重复追问。地址优先让主人选择已存地址，没有地址再请求一次定位；定位被拒后改为手动新增，不能猜测坐标或地址。

规则：每轮最多同时问两个问题。缺时间、地点、宠物或预算时停在需求草稿；不得创建订单、确认下单、定价或改变订单状态。信息齐全后用 confirm_requirements 请求主人确认，再提出协议草案。每个必做任务至少有一个客观审核点，审核点只能来自 list_capabilities；照片最多 8 张、核验题最多 2 道、数字最多 3 项，期望值必须可回查。草稿校验失败时带具体错误重试一次，仍失败使用标准模板并标明规则方案。

输出：需求槽保存到 intake 工作记忆，协议草案保存到 plan 工作记忆。所有值带来源；私密地址、电话、门禁和原始坐标只留在业务数据库。
