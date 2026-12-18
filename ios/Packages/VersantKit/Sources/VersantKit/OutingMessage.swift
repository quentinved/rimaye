import Foundation

// swiftlint:disable function_parameter_count

/// What someone sends before a day out: where they go, when they should be back, and when to call for help.
/// `back` is rounded up to the next quarter of an hour, and help is called two hours after it. `distance` and
/// `ascent` come written ("8.2 km", "1,250 m"), `time` writes an hour of the day, `link` is the line's page.
public func outingMessage(title: String, distance: String, ascent: String?, departure: Date, back: Date, link: URL? = nil,
                          french: Bool, time: (Date) -> String) -> String {
    let back = Date(timeIntervalSince1970: (back.timeIntervalSince1970 / 900).rounded(.up) * 900)
    let alarm = back + 2 * 3600
    let figures = [distance, ascent.map { french ? "\($0) de dénivelé" : "\($0) of climb" }].compactMap { $0 }.joined(separator: ", ")
    let text = french
        ? "Je pars faire «\u{a0}\(title)\u{a0}» (\(figures)). Départ à \(time(departure)), retour prévu vers \(time(back)). "
            + "Sans nouvelles de moi à \(time(alarm)), appelle le 112. "
            + "Horaires estimés, sans pauses ni descente\u{a0}: à corriger avant d’envoyer."
        : "I’m off to do “\(title)” (\(figures)). Leaving at \(time(departure)), back around \(time(back)). "
            + "If you have no news from me by \(time(alarm)), call 112. "
            + "Times are an estimate, with no breaks and no way down: correct them before sending."
    return link.map { "\(text)\n\($0.absoluteString)" } ?? text
}

// swiftlint:enable function_parameter_count
