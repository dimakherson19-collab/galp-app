//// galp_gleam/src/galp_router.gleam
//// Чистий функціональний модуль на мові Gleam (без сторонніх залежностей).
//// Рахує оцінку виживання, рівень ризику та клікабельні виходи
//// для всіх 7 рівнів архіву GALP.

pub type DangerClass {
  SafeMinusOne
  ClassOne
  ClassFour
  ClassFive
  ClassFivePlus
}

pub type ResourceStatus {
  Available
  Rare
  Unknown
  Missing
}

pub type LevelProfile {
  LevelProfile(
    id: String,
    danger: DangerClass,
    almond: ResourceStatus,
    supplies: ResourceStatus,
    exits: List(String),
  )
}

pub type RiskGrade {
  Safe
  Moderate
  Dangerous
  Critical
}

pub type SurvivalReport {
  SurvivalReport(
    id: String,
    score: Int,
    grade: RiskGrade,
    exits: List(String),
  )
}

fn clamp_score(value: Int) -> Int {
  case value < 5 {
    True -> 5
    False ->
      case value > 99 {
        True -> 99
        False -> value
      }
  }
}

fn danger_base_score(danger: DangerClass) -> Int {
  case danger {
    SafeMinusOne -> 95
    ClassOne -> 82
    ClassFour -> 34
    ClassFive -> 18
    ClassFivePlus -> 8
  }
}

fn resource_bonus(status: ResourceStatus, full_bonus: Int) -> Int {
  case status {
    Available -> full_bonus
    Rare -> full_bonus / 2
    Unknown -> 0
    Missing -> -full_bonus
  }
}

pub fn survival_score(level: LevelProfile) -> Int {
  let base = danger_base_score(level.danger)
  let water = resource_bonus(level.almond, 6)
  let food = resource_bonus(level.supplies, 4)

  base + water + food
  |> clamp_score
}

pub fn risk_grade(score: Int) -> RiskGrade {
  case score >= 80 {
    True -> Safe
    False ->
      case score >= 50 {
        True -> Moderate
        False ->
          case score >= 25 {
            True -> Dangerous
            False -> Critical
          }
      }
  }
}

pub fn find_level(id: String) -> Result(LevelProfile, String) {
  case id {
    "lvl-hub" ->
      Ok(LevelProfile(
        id: "lvl-hub",
        danger: SafeMinusOne,
        almond: Available,
        supplies: Available,
        exits: ["lvl-0-1", "lvl-37"],
      ))
    "lvl-37" ->
      Ok(LevelProfile(
        id: "lvl-37",
        danger: ClassOne,
        almond: Rare,
        supplies: Rare,
        exits: ["lvl-hub"],
      ))
    "lvl-0-1" ->
      Ok(LevelProfile(
        id: "lvl-0-1",
        danger: ClassFour,
        almond: Available,
        supplies: Unknown,
        exits: ["lvl-hub", "lvl-end-num"],
      ))
    "lvl-end-num" ->
      Ok(LevelProfile(
        id: "lvl-end-num",
        danger: ClassFour,
        almond: Missing,
        supplies: Missing,
        exits: ["lvl-hub"],
      ))
    "lvl-run" ->
      Ok(LevelProfile(
        id: "lvl-run",
        danger: ClassFivePlus,
        almond: Available,
        supplies: Available,
        exits: ["lvl-hub", "lvl-37"],
      ))
    "lvl-fun" ->
      Ok(LevelProfile(
        id: "lvl-fun",
        danger: ClassFive,
        almond: Available,
        supplies: Available,
        exits: ["lvl-fun-plus", "lvl-hub"],
      ))
    "lvl-fun-plus" ->
      Ok(LevelProfile(
        id: "lvl-fun-plus",
        danger: ClassFivePlus,
        almond: Available,
        supplies: Available,
        exits: ["lvl-fun", "lvl-run"],
      ))
    _ -> Error("Рівень не знайдено в базі Gleam: " <> id)
  }
}

pub fn analyze_level(id: String) -> Result(SurvivalReport, String) {
  case find_level(id) {
    Ok(profile) -> {
      let score = survival_score(profile)
      Ok(SurvivalReport(
        id: profile.id,
        score: score,
        grade: risk_grade(score),
        exits: profile.exits,
      ))
    }
    Error(reason) -> Error(reason)
  }
}