# install_packages.R — Dependencias para ClinVar Germline Re-Mapper (R Shiny)
paquetes <- c(
  "shiny",
  "bslib",
  "httr2",
  "xml2",
  "jsonlite",
  "cachem",
  "DT",
  "openxlsx",
  "readr",
  "dplyr",
  "stringr",
  "tibble"
)

faltantes <- paquetes[!(paquetes %in% installed.packages()[, "Package"])]
if (length(faltantes) > 0) {
  install.packages(faltantes, dependencies = TRUE)
}
message("Dependencias listas. Ejecuta la app con: shiny::runApp('app.R')")
