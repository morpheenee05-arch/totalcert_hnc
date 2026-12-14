use std::path::Path;

fn main() {
    let dir = std::env::temp_dir().join("jbootstrap-pathenv-smoke-test").join("bin");
    std::fs::create_dir_all(&dir).unwrap();

    let added_first = jbootstrap::jdk::pathenv::add_to_user_path(&dir).unwrap();
    let added_second = jbootstrap::jdk::pathenv::add_to_user_path(&dir).unwrap();

    println!("dir = {}", dir.display());
    println!("added_first = {added_first}, added_second = {added_second}");
    assert!(added_first, "первый вызов должен добавить запись");
    assert!(!added_second, "повторный вызов не должен дублировать запись");

    let _ = Path::new(&dir);
}
