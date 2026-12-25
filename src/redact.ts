export const HIDDEN = "[已隐藏]";

const patterns: [RegExp, string][] = [
  // “密码是 xxx”“api key: xxx”
  [/((?:密码|口令|验证码|密钥|password|passwd|pwd|api[ _-]?key|secret|token)\s*(?:是|为|:|：|=|is\b)\s*)\S+/gi, `$1${HIDDEN}`],
  // 常见的密钥格式，以及又长又乱、同时有字母和数字的字符串
  [/\b(?:sk|pk|rk|ghp|gho|github_pat|xox[a-z]|AKIA|AIza)[-_A-Za-z0-9]{8,}/g, HIDDEN],
  [/(?=[A-Za-z0-9+/_=-]*\d)(?=[A-Za-z0-9+/_=-]*[A-Za-z])[A-Za-z0-9+/_=-]{32,}/g, HIDDEN],
  // 9 位以上的数字：身份证、银行卡、账户号、手机号
  [/\d(?:[ -]?\d){8,}[Xx]?/g, HIDDEN],
];

/** 遮住密码、密钥、证件号和账号。发给整理线索的模型之前先过一遍。 */
export function redact(text: string): string {
  return patterns.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}
