use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use super::{
    RemoteState,
    auth::{self, Device},
    saved,
    server::{self, SharedSessions},
};
use crate::{
    people::{self, Access, GONE, GotifyInput, OWNER, PersonInput, SharedPeople},
    security,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PeopleView {
    remote: bool,
    alerts: bool,
    problem: Option<String>,
    people: Vec<PersonView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonView {
    id: String,
    name: String,
    access: Access,
    owner: bool,
    gotify_url: String,
    gotify_token_saved: bool,
    gotify_error: Option<String>,
    devices: Vec<Device>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DeviceLink {
    link: String,
    until: u64,
}

async fn sessions(app: &AppHandle) -> Option<SharedSessions> {
    let state = app.state::<RemoteState>();
    let running = state.0.lock().await;
    running.task.as_ref()?;
    running.sessions.clone()
}

pub async fn view(app: &AppHandle, current: Option<&str>) -> PeopleView {
    let sessions = sessions(app).await;
    let mut errors = security::gotify_errors().await;
    let (people, problem) = {
        let state = app.state::<SharedPeople>();
        let people = people::lock(&state);
        (people.all().to_vec(), people.problem().map(Into::into))
    };
    let devices = |id: &str| {
        sessions
            .as_ref()
            .map(|sessions| server::lock(sessions).devices(id, current, auth::now()))
            .unwrap_or_default()
    };
    PeopleView {
        remote: sessions.is_some(),
        alerts: security::supported(),
        problem,
        people: people
            .into_iter()
            .map(|person| PersonView {
                owner: person.id == OWNER,
                devices: devices(&person.id),
                gotify_error: errors
                    .remove(&person.id)
                    .filter(|_| person.gotify.is_some()),
                gotify_token_saved: person.gotify.is_some(),
                gotify_url: person.gotify.map(|gotify| gotify.url).unwrap_or_default(),
                access: person.access,
                name: person.name,
                id: person.id,
            })
            .collect(),
    }
}

pub fn save(app: &AppHandle, input: PersonInput) -> Result<(), String> {
    people::lock(&app.state::<SharedPeople>()).set(input)
}

pub async fn remove(app: &AppHandle, id: &str) -> Result<(), String> {
    people::lock(&app.state::<SharedPeople>()).remove(id)?;
    if let Some(sessions) = sessions(app).await
        && let Err(err) = server::lock(&sessions).close_person(id, auth::now())
    {
        eprintln!("Ruru: {err}");
    }
    Ok(())
}

pub async fn add(app: &AppHandle, person: &str) -> Result<DeviceLink, String> {
    let sessions = sessions(app)
        .await
        .ok_or("Turn on Remote access first. Devices open Ruru through it.")?;
    let address = saved(app).address;
    if people::lock(&app.state::<SharedPeople>())
        .get(person)
        .is_none()
    {
        return Err(GONE.into());
    }
    let (code, until) = server::lock(&sessions).add_code(person, auth::now())?;
    Ok(DeviceLink {
        link: format!("{address}{}#{code}", server::DEVICE),
        until,
    })
}

pub async fn sign_out(app: &AppHandle, id: &str) -> Result<(), String> {
    match sessions(app).await {
        Some(sessions) => server::lock(&sessions).close_id(id, auth::now()),
        None => Ok(()),
    }
}

#[tauri::command]
pub async fn people(app: AppHandle) -> PeopleView {
    view(&app, None).await
}

#[tauri::command]
pub async fn save_person(app: AppHandle, input: PersonInput) -> Result<PeopleView, String> {
    save(&app, input)?;
    Ok(view(&app, None).await)
}

#[tauri::command]
pub async fn remove_person(app: AppHandle, id: String) -> Result<PeopleView, String> {
    remove(&app, &id).await?;
    Ok(view(&app, None).await)
}

#[tauri::command]
pub async fn test_person_gotify(
    people: State<'_, SharedPeople>,
    id: Option<String>,
    gotify: GotifyInput,
) -> Result<(), String> {
    let saved = id.and_then(|id| people::lock(&people).get(&id)?.gotify.clone());
    let gotify = people::typed_gotify(saved.as_ref(), gotify)?.ok_or("Enter the Gotify URL.")?;
    security::test_gotify(gotify).await
}

#[tauri::command]
pub async fn add_device(app: AppHandle, person: String) -> Result<DeviceLink, String> {
    add(&app, &person).await
}

#[tauri::command]
pub async fn sign_out_device(app: AppHandle, id: String) -> Result<PeopleView, String> {
    sign_out(&app, &id).await?;
    Ok(view(&app, None).await)
}
