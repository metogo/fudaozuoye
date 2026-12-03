"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FEEDBACK_REMARK_KEYWORD = exports.FEEDBACK_SOURCE_PRESETS = exports.FEEDBACK_EXPERIENCE_OPTIONS = void 0;
exports.normalizeFeedbackSource = normalizeFeedbackSource;
exports.normalizeCnPhone = normalizeCnPhone;
exports.isValidCnMobilePhone = isValidCnMobilePhone;
exports.validateFeedbackPayload = validateFeedbackPayload;
exports.FEEDBACK_EXPERIENCE_OPTIONS = [
    { value: "smooth", label: "顺利" },
    { value: "slightly_stuck", label: "有点卡" },
    { value: "not_completed", label: "没完成" },
];
exports.FEEDBACK_SOURCE_PRESETS = {
    profile: {
        heading: "使用反馈 · 领专属优惠券",
        issueOptions: ["拍照识别不准", "讲解没看懂", "整页批改有误", "巩固卷/错题本问题", "没遇到问题", "其他"],
        detailPlaceholder: "比如：哪一步不够顺手、某道题识别有误差，或希望增加什么功能",
    },
    sheet_check: {
        heading: "整页批改反馈 · 领专属优惠券",
        issueOptions: ["漏题", "判错", "结果看不懂", "没遇到问题", "其他"],
        detailPlaceholder: "可以写题号和具体情况，例如：第 3 题答对了，却被判错",
    },
    paywall: {
        heading: "会员与支付反馈 · 领专属优惠券",
        issueOptions: ["还想再试试", "价格偏高", "没看懂会员权益", "支付遇到问题", "其他"],
        detailPlaceholder: "比如：我不确定会员是否包含整页批改",
    },
    notebook: {
        heading: "错题本反馈 · 领专属优惠券",
        issueOptions: ["录题识别不准", "复习/订正流程卡顿", "选题出卷不顺手", "没遇到问题", "其他"],
        detailPlaceholder: "可以写具体哪一步不够顺手，或想要什么新功能",
    },
    other: {
        heading: "使用反馈 · 领专属优惠券",
        issueOptions: ["拍照识别不准", "讲解没看懂", "整页批改有误", "没遇到问题", "其他"],
        detailPlaceholder: "可以写下遇到的具体情况或改进建议",
    },
};
exports.FEEDBACK_REMARK_KEYWORD = "小逗号";
const VALID_SOURCES = new Set(["profile", "sheet_check", "paywall", "notebook", "other"]);
const VALID_EXPERIENCES = new Set(["smooth", "slightly_stuck", "not_completed"]);
const CN_MOBILE_PHONE = /^1[3-9]\d{9}$/;
function normalizeFeedbackSource(raw) {
    if (typeof raw === "string" && VALID_SOURCES.has(raw)) {
        return raw;
    }
    return "profile";
}
function normalizeCnPhone(raw) {
    if (typeof raw !== "string")
        return "";
    return raw.replace(/[\s\-()（）]/g, "").trim();
}
function isValidCnMobilePhone(raw) {
    return CN_MOBILE_PHONE.test(normalizeCnPhone(raw));
}
function validateFeedbackPayload(raw) {
    if (!raw || typeof raw !== "object") {
        throw new Error("反馈内容不能为空");
    }
    const body = raw;
    const source = normalizeFeedbackSource(body.source);
    const experience = typeof body.experience === "string" ? body.experience.trim() : "";
    if (!VALID_EXPERIENCES.has(experience)) {
        throw new Error("请先选择「刚才用得怎么样？」");
    }
    const issueCategory = typeof body.issueCategory === "string" ? body.issueCategory.trim().slice(0, 40) : "";
    if (!issueCategory) {
        throw new Error("请选择「主要遇到什么问题？」");
    }
    const detail = typeof body.detail === "string" ? body.detail.replace(/\r\n/g, "\n").trim().slice(0, 1000) : "";
    const willingFollowUp = body.willingFollowUp === true;
    let parentPhone;
    if (willingFollowUp) {
        const cleaned = normalizeCnPhone(body.parentPhone);
        if (!cleaned) {
            throw new Error("勾选愿意接受回访后，请填写家长手机号");
        }
        if (!isValidCnMobilePhone(cleaned)) {
            throw new Error("请填写有效的 11 位中国大陆手机号");
        }
        parentPhone = cleaned;
    }
    return {
        source,
        experience: experience,
        issueCategory,
        detail,
        willingFollowUp,
        ...(parentPhone ? { parentPhone } : {}),
    };
}
