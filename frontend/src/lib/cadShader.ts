/**
 * 断面表示のCAD調の明るさ計算。建物・地形・完成形状は下の FACET 式を使う。
 *
 * 面ごとに一定の頂点法線を持つジオメトリでは、その法線をそのまま使う。位置の
 * スクリーン空間微分から法線を作ると、微分が2x2クアッド単位の値しか取れない
 * ため、表示スケールが整数でない（解像度スケール・ブラウザのズーム・DPR）
 * 環境では平坦面に網目状のモアレとして現れる。頂点法線が無い（未設定なら0に
 * なる）、または面内で補間されているジオメトリだけ微分で補う。
 */
export const CAD_LIGHTING_GLSL = `
// 面ごとに一定の頂点法線なら1、面内で補間されている（または法線が無い）なら0。
float cadUsesVertexNormal(vec3 normalEC)
{
    vec3 normalDeltaX = dFdx(normalEC);
    vec3 normalDeltaY = dFdy(normalEC);
    float normalSpread = dot(normalDeltaX, normalDeltaX) + dot(normalDeltaY, normalDeltaY);
    return length(normalEC) > 0.5 && normalSpread < 1e-6 ? 1.0 : 0.0;
}

float cadLightFactor(vec3 positionEC, vec3 normalEC)
{
    vec3 derivativeNormal = normalize(cross(dFdx(positionEC), dFdy(positionEC)));
    vec3 normal = cadUsesVertexNormal(normalEC) > 0.5
        ? normalEC / length(normalEC)
        : derivativeNormal;
    float light = max(dot(normal, normalize(czm_lightDirectionEC)), 0.0);
    return clamp(0.61 + 0.95 * light, 0.0, 1.0);
}
`

/**
 * 地形（高さ場メッシュ）・建物・完成形状（印刷プレビュー）で共通の明るさ計算。
 *
 * 地形の頂点法線は面の中で補間されるため、そのまま使うと三角形の稜線が消えて
 * 全体がぼやける。CAD調にポリゴンの向きが読めるよう、位置のスクリーン空間微分から
 * 三角形ごとに一定な法線を作る。位置は視点相対座標（czm_modelViewRelativeToEye）
 * なので微分の値はカメラ距離のオーダーに収まり、ECEFの絶対座標のように
 * float精度で潰れて筋状ノイズになることはない。
 *
 * 従来の建物用の式 (0.61 + 0.95 * light) は dot >= 0.41 で1に飽和し、日照面が
 * 純白に飛んでいた。全オブジェクトをこの式に揃え、太陽高度45°の平坦面
 * （light = 0.707）が 0.8828 になり、白に張り付かず日陰面との差も残るレンジにする。
 */
export const FACET_LIGHT_BASE = 0.6
export const FACET_LIGHT_GAIN = 0.4

export const CAD_FACET_LIGHTING_GLSL = `
float cadFacetLightFactor(vec3 positionEC)
{
    vec3 normal = normalize(cross(dFdx(positionEC), dFdy(positionEC)));
    float light = max(dot(normal, normalize(czm_lightDirectionEC)), 0.0);
    return ${FACET_LIGHT_BASE.toFixed(2)} + ${FACET_LIGHT_GAIN.toFixed(2)} * light;
}
`

/** 太陽高度45°の平坦面での明るさ。1に張り付くと起伏が飛ぶ。 */
export const FLAT_FACET_LIGHT_FACTOR = FACET_LIGHT_BASE + FACET_LIGHT_GAIN * Math.SQRT1_2

export const CAD_TERRAIN_FRAGMENT_SHADER = `
in vec3 v_positionEC;
in vec4 v_color;

${CAD_FACET_LIGHTING_GLSL}

void main()
{
    out_FragColor = czm_gammaCorrect(vec4(v_color.rgb * cadFacetLightFactor(v_positionEC), v_color.a));
}
`

export const CAD_VERTEX_SHADER = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec4 color;
in float batchId;

out vec3 v_positionEC;
out vec3 v_cadNormalEC;
out vec4 v_color;

void main()
{
    vec4 p = czm_computePosition();

    v_positionEC = (czm_modelViewRelativeToEye * p).xyz;
    v_cadNormalEC = czm_normal * normal;
    v_color = color;

    gl_Position = czm_modelViewProjectionRelativeToEye * p;
}
`

export const CAD_FRAGMENT_SHADER = `
in vec3 v_positionEC;
in vec4 v_color;

${CAD_FACET_LIGHTING_GLSL}

void main()
{
    // 完成形状は地形と同じ面単位の陰影で描く。建物プレビュー用の式
    // (0.61 + 0.95 * light) は日照面が飽和し、地形が白飛びするため使わない。
    out_FragColor = czm_gammaCorrect(vec4(v_color.rgb * cadFacetLightFactor(v_positionEC), v_color.a));
}
`

/**
 * 断面表示の本体用。頂点ごとの元メッシュX座標（sectionX）と断面位置の
 * uniform（sectionCutDir, sectionCutX）から切断面のどちら側かを補間し、
 * 切り取る側のフラグメントを捨てる。本体のジオメトリは作り直さない。
 * sectionCutDir=0 でクリップ無効。
 *
 * bottomFlag と bottomDeform は地形厚みのライブ変形用。地形厚みは底面だけを
 * ΔT だけ平行移動させるので、底面の頂点（bottomFlag=1）を world 上方向へ
 * 動かせば形状の再計算なしで毎フレーム追従できる。bottomDeform.x は分割表示の
 * 接地合わせ（パーツ全体）、bottomDeform.y は底面の増減分。
 *
 * shellDir と shellShift はシェル厚みのライブ変形用。中空の空洞面（内壁・天井）の
 * 頂点にだけ移動方向が入っており、厚みの増減分だけ動かせば本体の再構築が要らない。
 */
export const SECTION_CAD_VERTEX_SHADER = `
in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec4 color;
in float sectionX;
in float bottomFlag;
in vec3 shellDir;
in float batchId;

uniform float sectionCutDir;
uniform float sectionCutX;
uniform vec3 bottomUp;
uniform vec2 bottomDeform;
uniform float shellShift;

out vec3 v_positionEC;
out vec4 v_color;
out float v_sectionClip;

void main()
{
    vec4 p = czm_computePosition();
    p.xyz += bottomUp * (bottomDeform.x + bottomDeform.y * bottomFlag);
    p.xyz += shellDir * shellShift;

    v_positionEC = (czm_modelViewRelativeToEye * p).xyz;
    v_color = color;
    v_sectionClip = sectionCutDir * sectionX - sectionCutX;

    gl_Position = czm_modelViewProjectionRelativeToEye * p;
}
`

export const SECTION_CAD_FRAGMENT_SHADER = `
in vec3 v_positionEC;
in vec4 v_color;
in float v_sectionClip;

${CAD_FACET_LIGHTING_GLSL}

void main()
{
    // 切断平面の外側（残さない側）は描かない。
    if (v_sectionClip < 0.0) discard;
    out_FragColor = czm_gammaCorrect(vec4(v_color.rgb * cadFacetLightFactor(v_positionEC), v_color.a));
}
`
