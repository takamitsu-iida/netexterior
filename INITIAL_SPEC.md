# 基本設計書：3Dネットワーク機器ビューワ

## 1. システム概要・目的
* **概要：** 19インチラック（EIA-310準拠）およびネットワーク機器（Cisco等）の正確な物理寸法・テクスチャを用いた、ブラウザベースの3Dラック実装シミュレーションツール。
* **解決する課題：**
  * 機器の奥行きとラック有効奥行きのミスマッチによる「扉が閉まらない」物理干渉トラブルの防止。
  * 電源・LANケーブルの曲げ余裕（クリアランス）を考慮した事前設計。
  * 提案書・構築手順書向けの視覚的な3Dイメージおよび機器構成表（重量・消費電力・発熱量）の自動生成。
* **セキュリティ方針：** 顧客固有の機密情報（IPアドレス、ホスト名、ネットワーク構成図など）は一切入力・保存させず、メーカー公開の物理仕様データのみを扱う。

---

## 2. 技術スタック（MVP構成）
フロントエンド完結型（SPA）として構築し、初期のサーバー維持費をゼロに抑える。

* **フレームワーク：** React + TypeScript (Vite)
* **3D描画エンジン：** Three.js (`@react-three/fiber` および `@react-three/drei` を推奨。Reactと相性が良く、状態管理と3D表示を分離しやすい)
* **UIコンポーネント / スタイリング：** Tailwind CSS + Lucide React (アイコン)
* **状態管理：** Zustand（ラック内の機器配置リスト、選択中機器、カメラ視点などの管理）
* **データ永続化（初期）：** ブラウザの `localStorage` および JSONファイルのインポート/エクスポート機能

---

## 3. 画面構成・UIレイアウト
画面は直感的な操作ができる3ペイン構成とする。

1. **左ペイン：機器カタログ（パーツリスト）**
   * カテゴリ（Switch, Router, Firewall, UPS, Blank Panel等）ごとの絞り込み・検索。
   * 機器カード（型番、U数、奥行き、消費電力の簡易表示）と「ラックへ追加」ボタン。
2. **中央ペイン：3Dビューポート（メインキャンバス）**
   * 19インチラックと搭載機器のリアルタイム3D描画。
   * マウス操作：左ドラッグ（回転）、右ドラッグ（平行移動）、ホイール（ズーム）。
   * 視点プリセットボタン：「正面（Front）」「背面（Rear）」「斜め全体（Iso）」「側面透過（Side - 干渉確認用）」。
   * 表示切替トグル：「ラック扉の開閉」「ケーブルクリアランス（出っ張り）の可視化」「U番号ルーラー表示」。
3. **右ペイン：インスペクター＆集計サマリー**
   * **選択中機器の詳細：** 搭載U位置（1U〜42U）の上下移動、削除、詳細スペック表示。
   * **ラック全体サマリー（自動計算）：**
     * 空きU数 / 使用U数（例：12U / 42U）
     * 総重量（kg）※ラック耐荷重との比較
     * 総最大消費電力（W）
     * 総発熱量（BTU/h ＝ W × 3.412）
     * **物理干渉アラート：** 奥行きオーバーやU位置の重複を警告表示。

---

## 4. 3D空間・座標系の設計ルール
Three.js上の単位と現実のミリメートル（mm）を完全に一致させるため、**`1 unit = 1 mm`** と定義する。

* **座標軸の定義：**
  * **X軸（左右）：** ラックの幅方向（中心を `0` とし、`-241.3` 〜 `+241.3` が19インチパネル幅 `482.6mm`）。
  * **Y軸（上下）：** ラックの高さ方向（ラック最下部の1U底面を `0` とし、1Uあたり `44.45mm` ずつ加算）。
  * **Z軸（前後）：** ラックの奥行き方向（フロントマウントレールの前面を `0` とし、手前方向を `+Z`、ラック奥方向を `-Z` とする）。
* **機器の配置計算式：**
  * `u_position`（1始まりのU番号）と `u_height`（占有U数）を持つ機器のY座標（中心位置）は以下の通り。
  * `Height_mm = u_height * 44.45`
  * `Position_Y = ((u_position - 1) * 44.45) + (Height_mm / 2)`
  * `Position_Z = -(Depth_mm / 2)`（前面レールを基準に奥へ配置）

---

## 5. データモデル設計（TypeScript インターフェース）

GitHub Copilotにコードを書かせる際の基準となる型定義。

```typescript
// 19インチラックの定義
export interface RackSpec {
  id: string;
  name: string;
  totalUnits: number;          // 例: 42 (42U)
  outerWidthMm: number;        // 例: 600 or 700
  outerDepthMm: number;        // 例: 1000
  frontRailOffsetMm: number;   // 前面扉からフロントレールまでの距離 (例: 100)
  usableDepthMm: number;       // フロントレールから背面扉内面までの有効奥行き (例: 800)
  maxLoadKg: number;           // 最大耐荷重 (例: 1000)
}

// ネットワーク機器マスタの定義
export interface DeviceSpec {
  id: string;
  vendor: 'Cisco' | 'Generic';
  model: string;               // 例: "C9300-48P"
  category: 'Switch' | 'Router' | 'Security' | 'Power' | 'Other';
  uHeight: number;             // 占有U数 (1, 2, 4など)
  dimensionsMm: {
    width: number;             // 本体幅 (例: 445)
    height: number;            // 高さ (例: 44)
    depth: number;             // 奥行き (例: 409)
  };
  clearanceMm: {
    frontCable: number;        // 前面SFP/LANケーブル曲げ余裕 (例: 80)
    rearPowerCable: number;    // 背面電源ケーブル曲げ余裕 (例: 100)
  };
  specs: {
    weightKg: number;          // 重量 (kg)
    maxPowerW: number;         // 最大消費電力 (W)
    airflow: 'front-to-back' | 'back-to-front' | 'side-to-side';
  };
  textures?: {
    frontUrl?: string;         // 正面パネル画像パス (Visioステンシル等から抽出)
    rearUrl?: string;          // 背面パネル画像パス
  };
}

// ラック内に配置された機器インスタンス
export interface MountedDevice {
  instanceId: string;          // 一意のID (UUID)
  deviceId: string;            // DeviceSpecのIDを参照
  uPosition: number;           // 搭載開始U位置 (下端のU番号: 1〜42)
}
```

---

## 6. コアロジック仕様

### ① 物理干渉（衝突）判定ロジック
* **U位置の重複チェック：**
  * 配置済み機器の占有範囲 `[uPosition, uPosition + uHeight - 1]` が他の機器と1Uでも重なる場合、配置不可（または赤色ハイライト警告）。
* **奥行き・扉干渉チェック：**
  * 前面干渉：`clearanceMm.frontCable > rack.frontRailOffsetMm` の場合、前面扉とケーブルが干渉すると判定。
  * 背面干渉：`(dimensionsMm.depth + clearanceMm.rearPowerCable) > rack.usableDepthMm` の場合、背面扉と干渉すると判定し、3D空間上で該当機器の背面クリアランスボックスを**半透明の赤色**で描画する。

### ② 3Dテクスチャマッピング仕様
* 機器の3Dメッシュは `BoxGeometry(width, height, depth)` で生成する。
* 6面マテリアルのうち、前面（`+Z`面）と背面（`-Z`面）に `textures.frontUrl` / `rearUrl` を適用し、天面・底面・左右側面は機器の筐体色（ダークグレー `#2d3748` や Cisco特有のブルーグレー `#3b4c5e`）の単色マテリアルとする。
* 画像が未設定の場合は、型番テキストをCanvasで動的生成して前面テクスチャとして貼り付ける（フォールバック処理）。

---

## 7. 開発フェーズ（マイルストーン）

* **Phase 1：最小プロトタイプ（MVP）の構築**
  * Vite + React + Three.js 環境のセットアップ。
  * 42U標準ラックのワイヤーフレーム（または半透明フレーム）の描画。
  * Cisco Visioステンシル（`.vssx`）からサンプルデータ（Catalyst 9300, ISR 4331など3機種）の画像、サイズデータを取り出す
  * 抽出した画像と、主要20〜30機種のスペックJSONの組み込み。
  * 3DビューのPNGスクリーンショット出力（背景透過対応）および構成データのJSON保存・読込。
* **Phase 2：インタラクションと計算機能の実装**
  * カタログからの機器追加、U位置の上下移動、削除機能。
  * 側面透過ビューの切り替えと、ケーブルクリアランス（半透明ボックス）の可視化・干渉警告。
  * 総重量・総消費電力・発熱量（BTU）のリアルタイム集計。
* **Phase 3：実データの拡充とエクスポート機能**
  * Cisco Visioステンシル（`.vssx`）から抽出した画像と、主要20〜30機種のスペックJSONの組み込み。
  * 3DビューのPNGスクリーンショット出力（背景透過対応）および構成データのJSON保存・読込。
* **Phase 4：収益化・公開準備（SaaS化）**
  * 認証基盤と課金（Stripe等）の導入。
  * カスタム機器（他社製品）のユーザー独自登録機能の解放（Proプラン限定機能）。
