import type { InspectionParty, InspectionSection, InspectionTemplate } from '@werft/contracts';

/**
 * ADR 0339: starting points for on-site protocols. Texts are German server texts like the template catalog; everything
 * stays editable in the draft. No legal wording beyond checks – the parties decide what the protocol means.
 */
type Def = { parties: string[]; sections: [string, string[]][] };
const ROOM = ['Wände und Decken', 'Boden', 'Fenster und Türen', 'Elektro (Schalter, Steckdosen, Leuchten)', 'Heizkörper'];
const DEFS: Record<InspectionTemplate, Def> = {
  empty: { parties: ['Auftraggeber', 'Auftragnehmer'], sections: [['Allgemein', ['Erster Prüfpunkt']]] },
  construction: {
    parties: ['Bauherrenseite', 'Auftragnehmer', 'Bauleitung'],
    sections: [
      ['Allgemein', ['Leistung vollständig erbracht', 'Baustelle geräumt und gereinigt', 'Unterlagen übergeben (Pläne, Nachweise, Anleitungen)']],
      ['Rohbau und Hülle', ['Mauerwerk und Beton', 'Dach und Abdichtung', 'Fenster und Außentüren', 'Fassade']],
      ['Ausbau', ['Putz und Trockenbau', 'Estrich und Bodenbeläge', 'Fliesen', 'Innentüren', 'Malerarbeiten']],
      ['Haustechnik', ['Elektroinstallation', 'Sanitär', 'Heizung', 'Lüftung']],
      ['Außenanlagen', ['Wege und Zufahrt', 'Entwässerung']],
      ['Vereinbarungen', ['Restarbeiten mit Termin', 'Beginn der Gewährleistung festgehalten']],
    ],
  },
  apartment: {
    parties: ['Vermieter oder Verwaltung', 'Mieter'],
    sections: [
      ['Flur', ROOM],
      ['Küche', [...ROOM, 'Einbauküche und Geräte']],
      ['Bad', [...ROOM, 'Sanitärobjekte und Armaturen', 'Fliesen und Fugen']],
      ['Wohnzimmer', ROOM],
      ['Schlafzimmer', ROOM],
      ['Balkon oder Keller', ['Zustand', 'Geräumt']],
      ['Zählerstände (Wert in der Notiz)', ['Strom', 'Wasser kalt', 'Wasser warm', 'Heizung oder Gas']],
      ['Schlüssel (Anzahl in der Notiz)', ['Haustür', 'Wohnungstür', 'Briefkasten', 'Keller']],
    ],
  },
  vehicle: {
    parties: ['Kunde', 'Annahme'],
    sections: [
      ['Fahrzeug', ['Kennzeichen und Fahrgestellnummer geprüft', 'Kilometerstand (Wert in der Notiz)', 'Tankfüllung oder Ladestand']],
      ['Rundum (je Seite ein Foto)', ['Vorne', 'Fahrerseite', 'Hinten', 'Beifahrerseite', 'Dach']],
      ['Innenraum', ['Sitze und Verkleidung', 'Armaturenbrett und Warnleuchten', 'Wertsachen im Fahrzeug']],
      ['Räder', ['Felgen', 'Reifen und Profil']],
      ['Auftrag', ['Schaden laut Auftrag', 'Ersatzwagen vereinbart']],
    ],
  },
  commissioning: {
    parties: ['Betreiber', 'Lieferant', 'Arbeitssicherheit'],
    sections: [
      ['Montage', ['Aufstellung und Befestigung', 'Medien angeschlossen (Strom, Luft, Wasser)']],
      ['Sicherheit', ['Schutzeinrichtungen', 'Not-Halt geprüft', 'Kennzeichnung und Betriebsanweisung', 'Gefährdungsbeurteilung aktualisiert']],
      ['Funktion', ['Probebetrieb ohne Störung', 'Leistungswerte erreicht (Werte in der Notiz)']],
      ['Dokumentation', ['Betriebsanleitung', 'Schaltpläne', 'Konformitätserklärung', 'Wartungsplan']],
      ['Übergabe', ['Personal eingewiesen', 'Ersatzteile übergeben']],
    ],
  },
  event: {
    parties: ['Veranstaltungsleitung', 'Dienstleister', 'Location'],
    sections: [
      ['Sicherheit', ['Fluchtwege frei und gekennzeichnet', 'Feuerlöscher und Erste Hilfe', 'Kabelwege abgedeckt']],
      ['Aufbau', ['Bestuhlung und Tische laut Plan', 'Bühne und Tanzfläche', 'Deko und Floristik', 'Beschilderung']],
      ['Technik', ['Strom für alle Gewerke', 'Ton und Mikrofone getestet', 'Licht']],
      ['Service', ['Küche und Bar betriebsbereit', 'Garderobe und Toiletten']],
    ],
  },
  garden: {
    parties: ['Kunde', 'Garten- und Landschaftsbau'],
    sections: [
      ['Pflanzung', ['Pflanzen laut Pflanzplan', 'Rasen angelegt', 'Bewässerung funktioniert']],
      ['Bauliches', ['Wege und Terrasse', 'Mauern und Einfassungen', 'Entwässerung']],
      ['Übergabe', ['Pflegehinweise übergeben', 'Anwuchspflege vereinbart', 'Fläche geräumt']],
    ],
  },
};

export function fromTemplate(template: InspectionTemplate): { sections: InspectionSection[]; parties: InspectionParty[] } {
  const def = DEFS[template];
  return {
    parties: def.parties.map((role, i) => ({ id: `p${i + 1}`, role, name: '' })),
    sections: def.sections.map(([title, items], s) => ({ id: `s${s + 1}`, title, items: items.map((text, i) => ({ id: `s${s + 1}i${i + 1}`, text, state: null, note: '', photos: [] })) })),
  };
}
