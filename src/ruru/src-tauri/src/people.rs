use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use ring::hmac;
use serde::{Deserialize, Serialize};

use crate::{remote, settings::normalise_frigate_url};

pub const FILE: &str = "people.json";
pub const OWNER: &str = "owner";
const MAX_PEOPLE: usize = 16;
const MAX_NAME: usize = 40;

const TOKEN_AGAIN: &str =
    "Enter the Gotify application token again. It is needed when you change the Gotify URL.";
const NO_TOKEN: &str = "Enter the Gotify application token.";
pub const GONE: &str = "That person is no longer here.";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Admin,
    Incidents,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gotify {
    pub url: String,
    pub token: String,
}

impl std::fmt::Debug for Gotify {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Gotify({})", self.url)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub access: Access,
    #[serde(default)]
    pub gotify: Option<Gotify>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GotifyInput {
    pub url: String,
    pub token: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PersonInput {
    pub id: Option<String>,
    pub name: String,
    pub access: Access,
    pub gotify: Option<GotifyInput>,
}

pub fn owner(gotify: Option<Gotify>) -> Person {
    Person {
        id: OWNER.into(),
        name: "Owner".into(),
        access: Access::Admin,
        gotify,
    }
}

pub fn read(file: &Path) -> Result<Option<Vec<Person>>, String> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("{} could not be read: {err}", file.display())),
    };
    let mut list: Vec<Person> = serde_json::from_slice(&bytes)
        .map_err(|err| format!("{} is not valid: {err}", file.display()))?;
    match list.iter().position(|person| person.id == OWNER) {
        Some(at) => {
            let mut owner = list.remove(at);
            owner.access = Access::Admin;
            list.insert(0, owner);
        }
        None => list.insert(0, owner(None)),
    }
    Ok(Some(list))
}

pub fn typed_gotify(saved: Option<&Gotify>, typed: GotifyInput) -> Result<Option<Gotify>, String> {
    if typed.url.trim().is_empty() {
        return Ok(None);
    }
    let url = normalise_frigate_url(&typed.url)
        .map_err(|_| "Enter a Gotify URL starting with http:// or https://.")?;
    let token = typed.token.unwrap_or_default().trim().to_string();
    if token.len() > 256 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("That Gotify token is not valid.".into());
    }
    let token = match saved {
        _ if !token.is_empty() => token,
        Some(saved) if saved.url == url => saved.token.clone(),
        Some(_) => return Err(TOKEN_AGAIN.into()),
        None => return Err(NO_TOKEN.into()),
    };
    Ok(Some(Gotify { url, token }))
}

pub fn link_code(key: &str, person: &str, incident: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, key.as_bytes());
    let tag = hmac::sign(&key, format!("{person}\n{incident}").as_bytes());
    let bytes = &tag.as_ref()[..20];
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub struct People {
    file: PathBuf,
    list: Vec<Person>,
    problem: Option<String>,
    unsaved: bool,
}

impl People {
    pub fn load(
        file: PathBuf,
        old_gotify: impl FnOnce() -> Result<Option<Gotify>, String>,
    ) -> Self {
        let mut unsaved = false;
        let (list, problem) = match read(&file) {
            Ok(Some(list)) => (list, None),
            Ok(None) => match old_gotify() {
                Ok(gotify) => {
                    let list = vec![owner(gotify)];
                    let failed = save(&file, &list).err();
                    unsaved = failed.is_some();
                    (list, failed)
                }
                Err(err) => (vec![owner(None)], Some(err)),
            },
            Err(err) => (vec![owner(None)], Some(err)),
        };
        if let Some(problem) = &problem {
            eprintln!("Ruru: {problem}");
        }
        Self {
            file,
            list,
            problem,
            unsaved,
        }
    }

    fn check(&self) -> Result<(), String> {
        match &self.problem {
            Some(problem) if !self.unsaved || self.file.exists() => Err(problem.clone()),
            _ => Ok(()),
        }
    }

    pub fn saved(&self) -> bool {
        self.problem.is_none()
    }

    pub fn problem(&self) -> Option<&str> {
        self.problem.as_deref()
    }

    pub fn all(&self) -> &[Person] {
        &self.list
    }

    pub fn get(&self, id: &str) -> Option<&Person> {
        self.list.iter().find(|person| person.id == id)
    }

    pub fn set(&mut self, input: PersonInput) -> Result<(), String> {
        self.check()?;
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err("Enter a name.".into());
        }
        if name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
            return Err(format!("Use a name of at most {MAX_NAME} characters."));
        }
        let same = |person: &Person| person.name.to_lowercase() == name.to_lowercase();
        let others = |person: &&Person| Some(&person.id) != input.id.as_ref();
        if self.list.iter().filter(others).any(same) {
            return Err("Someone else has that name.".into());
        }
        let mut list = self.list.clone();
        let person = match &input.id {
            Some(id) => list
                .iter_mut()
                .find(|person| person.id == *id)
                .ok_or(GONE)?,
            None if list.len() >= MAX_PEOPLE => {
                return Err(format!("There can be at most {MAX_PEOPLE} people."));
            }
            None => {
                list.push(Person {
                    id: remote::random_id()?,
                    ..owner(None)
                });
                list.last_mut().ok_or(GONE)?
            }
        };
        person.name = name;
        if person.id != OWNER {
            person.access = input.access;
        } else if input.access != Access::Admin {
            return Err("The owner is always an admin.".into());
        }
        if let Some(gotify) = input.gotify {
            person.gotify = typed_gotify(person.gotify.as_ref(), gotify)?;
        }
        self.replace(list)
    }

    pub fn remove(&mut self, id: &str) -> Result<(), String> {
        if id == OWNER {
            return Err("The owner can’t be removed.".into());
        }
        self.check()?;
        let mut list = self.list.clone();
        list.retain(|person| person.id != id);
        if list.len() == self.list.len() {
            return Err(GONE.into());
        }
        self.replace(list)
    }

    fn replace(&mut self, list: Vec<Person>) -> Result<(), String> {
        save(&self.file, &list)?;
        self.problem = None;
        self.list = list;
        Ok(())
    }
}

fn save(file: &Path, list: &[Person]) -> Result<(), String> {
    let write = || -> io::Result<()> {
        if let Some(folder) = file.parent() {
            fs::create_dir_all(folder)?;
        }
        remote::replace_private(file, &serde_json::to_string(list)?)
    };
    write().map_err(|err| format!("The people could not be saved: {err}"))
}

pub type SharedPeople = Arc<Mutex<People>>;

pub fn lock(people: &SharedPeople) -> MutexGuard<'_, People> {
    people.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::remote::tests::TempDir;

    pub fn input(id: Option<&str>, name: &str, access: Access) -> PersonInput {
        PersonInput {
            id: id.map(Into::into),
            name: name.into(),
            access,
            gotify: None,
        }
    }

    fn gotify(url: &str, token: Option<&str>) -> GotifyInput {
        GotifyInput {
            url: url.into(),
            token: token.map(Into::into),
        }
    }

    fn load(dir: &TempDir) -> People {
        People::load(dir.0.join(FILE), || Ok(None))
    }

    fn old() -> Gotify {
        Gotify {
            url: "https://gotify.local".into(),
            token: "secret".into(),
        }
    }

    #[test]
    fn an_old_gotify_that_cannot_be_read_is_not_lost() {
        let dir = TempDir::new();
        let mut people = People::load(dir.0.join(FILE), || Err("Not valid.".into()));
        assert!(!people.saved());
        let me = input(Some(OWNER), "Me", Access::Admin);
        assert_eq!(people.set(me), Err("Not valid.".into()));
        assert_eq!(people.remove("sam"), Err("Not valid.".into()));
        assert!(!dir.0.join(FILE).exists(), "nothing was saved without it");
        let next = People::load(dir.0.join(FILE), || Ok(Some(old())));
        assert_eq!(next.get(OWNER).unwrap().gotify, Some(old()));
    }

    #[cfg(unix)]
    #[test]
    fn a_first_save_that_failed_may_be_tried_again() {
        let dir = TempDir::new();
        std::os::unix::fs::symlink("/nowhere/ruru", &dir.0).unwrap();
        let mut people = People::load(dir.0.join(FILE), || Ok(Some(old())));
        assert!(!people.saved());
        fs::remove_file(&dir.0).unwrap();
        let me = input(Some(OWNER), "Me", Access::Admin);
        people.set(me).unwrap();
        assert!(people.saved());
        assert_eq!(load(&dir).get(OWNER).unwrap().gotify, Some(old()));
    }

    #[test]
    fn an_upgrade_gives_the_owner_the_saved_gotify_once() {
        let dir = TempDir::new();
        let first = People::load(dir.0.join(FILE), || Ok(Some(old())));
        assert!(first.saved());
        assert_eq!(first.get(OWNER).unwrap().gotify, Some(old()));
        let again = People::load(dir.0.join(FILE), || panic!("asked again"));
        assert_eq!(again.all(), first.all());
        assert!(!format!("{:?}", again.all()).contains("secret"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.0.join(FILE)).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn people_are_added_changed_and_removed() {
        let dir = TempDir::new();
        let mut people = load(&dir);
        people.set(input(None, " Sam ", Access::Incidents)).unwrap();
        let sam = people.all()[1].clone();
        assert_eq!((sam.name.as_str(), sam.access), ("Sam", Access::Incidents));
        assert_eq!(sam.id.len(), 32);
        people
            .set(input(Some(&sam.id), "Sam", Access::Admin))
            .unwrap();
        assert_eq!(load(&dir).get(&sam.id).unwrap().access, Access::Admin);
        for (id, name) in [(None, "sam"), (None, " "), (Some("gone"), "Kim")] {
            assert!(
                people.set(input(id, name, Access::Admin)).is_err(),
                "{name}"
            );
        }
        assert!(
            people
                .set(input(None, &"a".repeat(41), Access::Admin))
                .is_err()
        );
        people.remove(&sam.id).unwrap();
        assert!(people.remove(&sam.id).is_err());
        assert_eq!(load(&dir).all().len(), 1);
    }

    #[test]
    fn the_owner_stays_and_stays_an_admin() {
        let dir = TempDir::new();
        let mut people = load(&dir);
        assert!(people.remove(OWNER).is_err());
        assert!(
            people
                .set(input(Some(OWNER), "Me", Access::Incidents))
                .is_err()
        );
        people.set(input(Some(OWNER), "Me", Access::Admin)).unwrap();
        let file = dir.0.join(FILE);
        let changed = fs::read_to_string(&file).unwrap();
        fs::write(&file, changed.replace("admin", "incidents")).unwrap();
        assert_eq!(load(&dir).get(OWNER).unwrap().access, Access::Admin);
        fs::write(&file, "[]").unwrap();
        assert_eq!(load(&dir).all().len(), 1);
    }

    #[test]
    fn a_file_that_cannot_be_read_is_left_alone() {
        let dir = TempDir::new();
        fs::create_dir_all(&dir.0).unwrap();
        fs::write(dir.0.join(FILE), "nonsense").unwrap();
        let mut people = load(&dir);
        assert!(!people.saved());
        assert_eq!(people.all().len(), 1, "the owner alone");
        assert!(
            people
                .problem()
                .unwrap()
                .contains("people.json is not valid")
        );
        assert!(people.set(input(None, "Sam", Access::Admin)).is_err());
        assert_eq!(fs::read_to_string(dir.0.join(FILE)).unwrap(), "nonsense");
    }

    #[test]
    fn a_saved_token_is_kept_only_for_its_own_server() {
        let first = typed_gotify(None, gotify("https://gotify.local/", Some(" token ")));
        let saved = first.unwrap().unwrap();
        assert_eq!(saved.url, "https://gotify.local");
        assert_eq!(saved.token, "token");
        let same = typed_gotify(Some(&saved), gotify("https://gotify.local", None));
        assert_eq!(same.unwrap().unwrap(), saved);
        for other in ["https://other.local", "http://gotify.local"] {
            let moved = typed_gotify(Some(&saved), gotify(other, None));
            assert_eq!(moved, Err(TOKEN_AGAIN.into()));
        }
        assert_eq!(typed_gotify(Some(&saved), gotify(" ", None)), Ok(None));
        for bad in [
            gotify("gotify", Some("token")),
            gotify("https://gotify.local", None),
            gotify("https://gotify.local", Some("a\nb")),
        ] {
            assert!(typed_gotify(None, bad.clone()).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn each_person_incident_and_key_has_its_own_link() {
        let codes = [
            link_code("key", "sam", "1000-ab"),
            link_code("key", "kim", "1000-ab"),
            link_code("key", "sam", "2000-ab"),
            link_code("other", "sam", "1000-ab"),
        ];
        for (at, code) in codes.iter().enumerate() {
            assert_eq!(code.len(), 40);
            assert!(!codes[..at].contains(code));
        }
        assert_eq!(codes[0], link_code("key", "sam", "1000-ab"));
    }
}
